// Server-side configuration. Everything here comes from Supabase Edge Function secrets and is never sent to browsers.
// Supabase provides SUPABASE_URL, SUPABASE_DB_URL, SUPABASE_ANON_KEY / SUPABASE_PUBLISHABLE_KEYS and
// SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEYS automatically. The rest is set with `supabase secrets set`.

const get = (k: string) => (Deno.env.get(k) ?? '').trim();

function fromKeySet(name: string): string {
  const raw = get(name);
  if (!raw) return '';
  try { return JSON.parse(raw).default ?? ''; } catch { return ''; }
}

export const env = {
  supabaseUrl: get('SUPABASE_URL').replace(/\/$/, ''),
  dbUrl: get('SUPABASE_DB_URL'),
  // Public key (safe in browsers) — used only to call Supabase Auth on behalf of a user.
  publicKey: get('SUPABASE_ANON_KEY') || fromKeySet('SUPABASE_PUBLISHABLE_KEYS'),
  // Secret key (bypasses RLS) — used for Auth admin operations (staff accounts, account deletion).
  secretKey: get('SUPABASE_SERVICE_ROLE_KEY') || fromKeySet('SUPABASE_SECRET_KEYS'),
  // Public URL of the website (e-mail links, payment redirects, CORS)
  siteUrl: (get('APP_URL') || get('SITE_URL') || 'http://localhost:5173').replace(/\/$/, ''),   // APP_URL and SITE_URL are synonyms
  // Extra allowed browser origins, comma separated (e.g. Vercel preview URLs)
  allowedOrigins: get('ALLOWED_ORIGINS').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  mollieApiKey: get('MOLLIE_API_KEY'),
  // The built-in test payment page exists ONLY when there is no Mollie key AND this flag is explicitly 'true'.
  allowTestPayments: !get('MOLLIE_API_KEY') && get('ALLOW_TEST_PAYMENTS') === 'true',
  resendApiKey: get('RESEND_API_KEY'),
  // SMTP mailbox (e.g. Gmail + app password), used when there is no RESEND_API_KEY. Port 465 = implicit TLS.
  smtpHost: get('SMTP_HOST'),
  smtpPort: Number(get('SMTP_PORT') || 465),
  smtpSecure: get('SMTP_SECURE') !== 'false',
  smtpUser: get('SMTP_USER'),
  smtpPass: get('SMTP_PASSWORD'),
  // Max. marketing mails per 24 h via SMTP, so order/account mails keep room in the mailbox's daily limit.
  smtpMarketingDaily: Number(get('SMTP_MARKETING_DAILY') || 200),
  // Gmail only sends as the logged-in address, so that is the default sender with SMTP.
  emailFrom: get('EMAIL_FROM') || (get('SMTP_USER') && !get('RESEND_API_KEY') ? `Nachtdraken <${get('SMTP_USER')}>` : 'Nachtdraken <bestellingen@nachtdraken.nl>'),
  emailReplyTo: get('EMAIL_REPLY_TO'),
  // Resend API base (only overridden by the local test harness, which imitates Resend)
  resendApiUrl: (get('RESEND_API_URL') || 'https://api.resend.com').replace(/\/$/, ''),
  // Signing secret of the Resend webhook (whsec_...), Resend → Webhooks → your endpoint
  resendWebhookSecret: get('RESEND_WEBHOOK_SECRET'),
  // Secret of the Supabase "Send Email Hook" (v1,whsec_...), Authentication → Hooks
  sendEmailHookSecret: get('SEND_EMAIL_HOOK_SECRET'),
  // How long Supabase's e-mail links stay valid (Authentication → Email → "Email OTP Expiration"), for the e-mail text
  authLinkValidMinutes: Number(get('AUTH_LINK_VALID_MINUTES') || 60),
  // Shared secret for scheduled jobs (pg_cron → scheduled-jobs / abandoned-cart)
  cronSecret: get('CRON_SECRET'),
};

/** Public URL at which this project's functions are reachable (Mollie webhook target). */
export const functionsUrl = () => `${env.supabaseUrl}/functions/v1`;
