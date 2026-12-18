// auth-email — Supabase Auth "Send Email Hook". Supabase Auth creates and checks every verification / reset link
// itself; it calls this function (instead of its own mail server) with the user and the one-time token hash. We turn
// that into a branded Nachtdraken e-mail, send it through Resend and log it in email_logs.
//   POST /auth-email   Standard Webhooks request from Supabase Auth (headers webhook-id, webhook-timestamp,
//                      webhook-signature; secret SEND_EMAIL_HOOK_SECRET = "v1,whsec_…" from Authentication → Hooks)
// Answer: 200 {} when the mail was sent (or queued for a retry after a temporary Resend problem); otherwise
// {"error":{"http_code":…,"message":…}} so Supabase Auth shows the sign-up / reset as failed instead of pretending.
import { one } from '../_shared/db.ts';
import { env } from '../_shared/env.ts';
import { createApp, serve } from '../_shared/http.ts';
import { verifyWebhookSignature } from '../_shared/security.ts';
import { sendAuthEmail, SendError } from '../_shared/email.ts';

const app = createApp('auth-email');

const fail = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { http_code: status, message } }), { status, headers: { 'content-type': 'application/json' } });

const NOTICES: Record<string, string> = {
  phone_changed_notification: 'Het telefoonnummer van je account is gewijzigd.',
  identity_linked_notification: 'Er is een nieuwe inlogmethode aan je account gekoppeld.',
  identity_unlinked_notification: 'Er is een inlogmethode van je account losgekoppeld.',
  mfa_factor_enrolled_notification: 'Er is tweestapsverificatie aan je account toegevoegd.',
  mfa_factor_unenrolled_notification: 'Er is tweestapsverificatie van je account verwijderd.',
};

/** Links go to our own pages (which verify the token with Supabase); the host must be one of ours. */
function siteBase(redirectTo: string | undefined) {
  const ours = [env.siteUrl, ...env.allowedOrigins].map((u) => { try { return new URL(u).origin; } catch { return ''; } });
  try {
    const o = new URL(String(redirectTo ?? '')).origin;
    if (ours.includes(o)) return o;
  } catch { /* fall back */ }
  return env.siteUrl;
}

app.post('/', async (c) => {
  const raw = await c.req.text();
  if (!env.sendEmailHookSecret) return fail(500, 'Send Email Hook is niet ingesteld (SEND_EMAIL_HOOK_SECRET ontbreekt).');
  const ok = await verifyWebhookSignature(env.sendEmailHookSecret, c.req.header('webhook-id') ?? '', c.req.header('webhook-timestamp') ?? '',
    c.req.header('webhook-signature') ?? '', raw);
  if (!ok) return fail(401, 'Ongeldige handtekening.');

  let p: any;
  try { p = JSON.parse(raw); } catch { return fail(400, 'Ongeldige invoer.'); }
  const user = p?.user ?? {};
  const d = p?.email_data ?? {};
  const type = String(d.email_action_type ?? '');
  const meta = user.user_metadata ?? {};
  const naam = String(meta.name ?? meta.full_name ?? '').trim().split(/\s+/)[0] || 'daar';
  const base = siteBase(d.redirect_to);
  const verifyLink = (hash: string, t: string) => `${base}/account/verifieren?token_hash=${encodeURIComponent(hash)}&type=${t}`;
  const minutes = env.authLinkValidMinutes;
  const geldigheid = minutes % 60 === 0 ? `${minutes / 60} uur` : `${minutes} minuten`;
  const customer = user.id ? await one<{ id: string }>(`select id from customers where user_id = $1`, [user.id]) : null;
  const customerId = customer?.id ?? null;

  const mails: { templateKey: string; to: string; vars: Record<string, string>; secret: Record<string, string> }[] = [];
  const v = { naam, geldigheid };
  switch (type) {
    case 'signup':
      mails.push({ templateKey: 'auth_signup', to: user.email, vars: v, secret: { link: verifyLink(d.token_hash, 'signup') } });
      break;
    case 'recovery':
      mails.push({ templateKey: 'auth_recovery', to: user.email, vars: v,
        secret: { link: `${base}/wachtwoord-herstellen?token_hash=${encodeURIComponent(d.token_hash)}&type=recovery` } });
      break;
    case 'magiclink':
    case 'email':
      mails.push({ templateKey: 'auth_magiclink', to: user.email, vars: v, secret: { link: verifyLink(d.token_hash, 'email'), code: String(d.token ?? '') } });
      break;
    case 'invite':
      mails.push({ templateKey: 'auth_invite', to: user.email, vars: v, secret: { link: verifyLink(d.token_hash, 'invite') } });
      break;
    case 'email_change': {
      const newEmail = String(user.new_email ?? '');
      const vv = { ...v, nieuw_email: newEmail };
      // Supabase's field names are crossed here (documented): with secure e-mail change the CURRENT address gets
      // token_hash_new and the NEW address gets token_hash. Without it only the new address gets a mail (token_hash).
      if (d.token_hash_new) {
        mails.push({ templateKey: 'auth_email_change_current', to: user.email, vars: vv, secret: { link: verifyLink(d.token_hash_new, 'email_change') } });
      }
      if (newEmail && d.token_hash) {
        mails.push({ templateKey: 'auth_email_change', to: newEmail, vars: vv, secret: { link: verifyLink(d.token_hash, 'email_change') } });
      }
      break;
    }
    case 'reauthentication':
      mails.push({ templateKey: 'auth_reauthentication', to: user.email, vars: v, secret: { code: String(d.token ?? '') } });
      break;
    case 'password_changed_notification':
      mails.push({ templateKey: 'auth_password_changed', to: user.email, vars: v, secret: {} });
      break;
    case 'email_changed_notification':
      mails.push({ templateKey: 'auth_email_changed', to: String(d.old_email || user.email), vars: { ...v, nieuw_email: String(user.email ?? '') }, secret: {} });
      break;
    default:
      if (NOTICES[type]) mails.push({ templateKey: 'auth_security_notice', to: user.email, vars: { ...v, melding: NOTICES[type]! }, secret: {} });
      else console.warn(`[auth-email] unknown email_action_type "${type}"`);
  }

  try {
    for (const m of mails) await sendAuthEmail({ ...m, customerId });
  } catch (e) {
    const msg = e instanceof SendError ? e.message : 'E-mail kon niet worden verstuurd.';
    console.error('[auth-email]', type, msg);
    return fail(500, msg);
  }
  return c.json({});
});

export default serve(app);
