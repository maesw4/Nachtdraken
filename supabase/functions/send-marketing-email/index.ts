// send-marketing-email — promotion campaign to a customer segment. Admins only.
//   POST /send-marketing-email   { segment, subject, message, ctaLabel?, ctaUrl?, dryRun? }
// AVG/GDPR + Telecommunicatiewet (art. 11.7): only customers who opted in (marketing_consent) receive it; consent is
// checked again right before each message is sent, every message has a personal unsubscribe link and a one-click
// List-Unsubscribe header. Blocked customers never receive marketing. The campaign text is stored on each message.
// The x-idempotency-key header (or the generated campaign id) prevents sending a campaign twice.
import { z } from 'zod';
import { one, q } from '../_shared/db.ts';
import { badRequest, conflict } from '../_shared/errors.ts';
import { audit, body, createApp, rateLimit, requireAdmin, serve } from '../_shared/http.ts';
import { queueEmail, processEmailQueue } from '../_shared/email.ts';
import { segmentSql } from '../_shared/crm.ts';
import { getSettings } from '../_shared/settings.ts';
import { env } from '../_shared/env.ts';

const app = createApp('send-marketing-email');

app.post('/', async (c) => {
  const u = requireAdmin(c);
  const s = await getSettings();
  const b = await body(c, z.object({
    segment: z.string().max(40).default('alle'), subject: z.string().trim().min(3, 'Vul een onderwerp in.').max(200),
    message: z.string().trim().min(10, 'Je bericht is te kort.').max(5000),
    ctaLabel: z.string().trim().max(40).default('Bekijk de aanbiedingen'),
    ctaUrl: z.string().trim().max(300).default('/aanbiedingen').refine((v) => v.startsWith('/') || /^https:\/\//.test(v), 'De link moet met / of https:// beginnen.'),
    dryRun: z.boolean().default(false),
  }));
  const seg = b.segment === 'alle' ? 'true' : segmentSql(b.segment, s);
  if (!seg) throw badRequest('Onbekend segment.');
  const tpl = await one<any>(`select enabled from email_templates where key = 'promotion'`);
  if (!tpl?.enabled && !b.dryRun) throw conflict('De template "Promotie" staat uit. Zet hem aan bij E-mail → Templates.');
  const recipients = await q<any>(`select c.id, c.email, c.name from customers c join customer_stats st on st.customer_id = c.id
                                    where c.merged_into is null and c.marketing_consent and c.status = 'actief' and ${seg}`);
  if (b.dryRun) return c.json({ recipients: recipients.length });
  await rateLimit(`campaign:${u.id}`, 5, 3600);
  const key = (c.req.header('x-idempotency-key') ?? '').trim().slice(0, 100) || crypto.randomUUID();
  if (await one(`select 1 from audit_logs where action = 'email.campaign' and entity_id = $1`, [key])) throw conflict('Deze campagne is al verstuurd.', 'duplicate');
  const cta = b.ctaUrl.startsWith('http') ? b.ctaUrl : `{{site_url}}${b.ctaUrl}`;
  const bodyTpl = `Hoi {{naam}},\n\n${b.message}\n\n[[${b.ctaLabel.replace(/[|\]]/g, '')}|${cta}]]`;
  let queued = 0;
  for (const r of recipients) {
    const m = await queueEmail({ templateKey: 'promotion', to: r.email, customerId: r.id,
      vars: { naam: (r.name || '').split(' ')[0] || 'daar', __subject: b.subject, __body: bodyTpl }, dedupeKey: `campaign:${key}:${r.id}` });
    if (m?.status === 'queued') queued++;
  }
  await audit(u.id, 'email.campaign', 'email', key, { segment: b.segment, recipients: recipients.length, subject: b.subject });
  // Send the first batch now; the rest goes out with the scheduled e-mail job (every minute).
  const first = await processEmailQueue(25);
  return c.json({ recipients: recipients.length, queued, sentNow: first.sent, provider: env.resendApiKey ? 'resend' : 'log' });
});

export default serve(app);
