// resend-webhook — delivery events from Resend (email.sent / delivered / delivery_delayed / bounced / complained /
// failed / suppressed). Updates the matching email_logs row so E-mailbeheer shows what really happened.
//   POST /resend-webhook   signed by Resend (Svix): headers svix-id, svix-timestamp, svix-signature;
//                          secret RESEND_WEBHOOK_SECRET = "whsec_…" (Resend → Webhooks → your endpoint → Signing secret)
// Resend retries a call until it gets a 2xx and may deliver the same event more than once: every svix-id is stored in
// email_webhook_events, a repeat is acknowledged and ignored. A message never moves back (late "delivered" after a bounce).
import { q } from '../_shared/db.ts';
import { env } from '../_shared/env.ts';
import { createApp, serve } from '../_shared/http.ts';
import { verifyWebhookSignature } from '../_shared/security.ts';
import { applyDeliveryEvent } from '../_shared/email.ts';

const app = createApp('resend-webhook');

app.post('/', async (c) => {
  const raw = await c.req.text();
  if (!env.resendWebhookSecret) return c.json({ error: 'RESEND_WEBHOOK_SECRET ontbreekt' }, 503);
  const id = c.req.header('svix-id') ?? '';
  const ok = await verifyWebhookSignature(env.resendWebhookSecret, id, c.req.header('svix-timestamp') ?? '', c.req.header('svix-signature') ?? '', raw);
  if (!ok) return c.json({ error: 'Ongeldige handtekening' }, 401);

  let ev: any;
  try { ev = JSON.parse(raw); } catch { return c.json({ error: 'Ongeldige invoer' }, 400); }
  const type = String(ev?.type ?? '');
  const data = ev?.data ?? {};
  // Keep only what is needed to understand a delivery problem (no recipient address, subject or content).
  const keep = { type, created_at: ev?.created_at, data: { email_id: data.email_id, bounce: data.bounce, failed: data.failed } };
  const fresh = await q(`insert into email_webhook_events (id, type, provider_message_id, payload) values ($1,$2,$3,$4)
                         on conflict (id) do nothing returning id`, [id, type, data.email_id ?? null, JSON.stringify(keep)]);
  if (!fresh.length) return c.json({ ok: true, duplicate: true });
  if (!type.startsWith('email.')) return c.json({ ok: true, ignored: true });
  try {
    const outcome = await applyDeliveryEvent(type, data);
    return c.json({ ok: true, outcome });
  } catch (e) {
    // Forget the id so Resend's retry is processed instead of being taken for a duplicate.
    await q(`delete from email_webhook_events where id = $1`, [id]);
    throw e;
  }
});

export default serve(app);
