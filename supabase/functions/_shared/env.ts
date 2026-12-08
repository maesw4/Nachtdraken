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
  siteUrl: (get('SITE_URL') || 'http://localhost:5173').replace(/\/$/, ''),
  // Extra allowed browser origins, comma separated (e.g. Vercel preview URLs)
  allowedOrigins: get('ALLOWED_ORIGINS').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  mollieApiKey: get('MOLLIE_API_KEY'),
  // The built-in test payment page exists ONLY when there is no Mollie key AND this flag is explicitly 'true'.
  allowTestPayments: !get('MOLLIE_API_KEY') && get('ALLOW_TEST_PAYMENTS') === 'true',
  resendApiKey: get('RESEND_API_KEY'),
  emailFrom: get('EMAIL_FROM') || 'Nachtdraken <bestellingen@nachtdraken.nl>',
  emailReplyTo: get('EMAIL_REPLY_TO'),
  // Shared secret for scheduled jobs (pg_cron → scheduled-jobs / abandoned-cart)
  cronSecret: get('CRON_SECRET'),
};

/** Public URL at which this project's functions are reachable (Mollie webhook target). */
export const functionsUrl = () => `${env.supabaseUrl}/functions/v1`;
