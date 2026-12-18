// Data layer. Pages call api.get('/products'), api.post('/cart/items', …) etc.; this file routes each call to the
// right Supabase service:
//   • public catalogue + the customer's own data → Postgres RPC functions (Row Level Security applies)
//   • sign-up / login / password → Supabase Auth
//   • everything that changes data (cart, checkout, account, beheer) → Supabase Edge Functions
//   • image uploads in the beheerpaneel → Supabase Storage (staff-only bucket policies)
// The browser never talks to the database tables directly and never sees a secret key.
import { supabase, SUPABASE_KEY, SUPABASE_URL, supabaseConfigured } from './supabase';
import { prepareImage, type ImageKind } from './image';
import { analyticsSessionId } from './analytics';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: any) { super(message); }
}

const OFFLINE = 'Geen verbinding. Controleer je internet en probeer het opnieuw.';
const GENERIC = 'Er ging iets mis. Probeer het opnieuw.';
const NOT_CONFIGURED = 'De webshop is nog niet gekoppeld aan de database. Probeer het later opnieuw.';

// ───────── Cart token ─────────
// The cart lives in the database; the browser only keeps a random token that identifies it (like a cookie would).
const CART_KEY = 'nd_cart';
export const cartToken = {
  get: () => { try { return localStorage.getItem(CART_KEY); } catch { return null; } },
  set: (t: string) => { try { localStorage.setItem(CART_KEY, t); } catch { /* private mode */ } },
  clear: () => { try { localStorage.removeItem(CART_KEY); } catch { /* ignore */ } },
};

async function accessToken() {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

// ───────── Edge Functions ─────────
async function fn<T>(method: string, name: string, path = '', body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
  if (!supabaseConfigured) throw new ApiError(503, NOT_CONFIGURED);
  const token = await accessToken();
  const headers: Record<string, string> = { apikey: SUPABASE_KEY, ...extraHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  const ct = cartToken.get();
  if (ct) headers['x-cart-token'] = ct;
  if (name === 'create-order') { const sid = analyticsSessionId(); if (sid) headers['x-nd-session'] = sid; }
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/${name}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, OFFLINE);
  }
  const issued = res.headers.get('x-cart-token');
  const data = await res.json().catch(() => ({}));
  if (issued) cartToken.set(issued);
  else if (data && typeof data.cartToken === 'string') cartToken.set(data.cartToken);
  if (!res.ok) throw new ApiError(res.status, data.error ?? GENERIC, data.code, data.details);
  return data as T;
}

// ───────── RPC (read-only Postgres functions) ─────────
async function rpc<T>(name: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!supabaseConfigured) throw new ApiError(503, NOT_CONFIGURED);
  const { data, error } = await supabase.rpc(name, params);
  if (error) {
    if (/fetch|network/i.test(error.message)) throw new ApiError(0, OFFLINE);
    console.error(`[rpc ${name}]`, error.code, error.message);
    throw new ApiError(error.code === 'PGRST202' ? 404 : 500, GENERIC, error.code);
  }
  return data as T;
}

// ───────── Supabase Auth ─────────
// Supabase Auth error codes (error.code) → Dutch. Messages are matched as a fallback for older responses.
// Technical details are never shown to customers; unknown errors are logged to the console and shown generically.
const AUTH_CODES: Record<string, string> = {
  invalid_credentials: 'E-mailadres of wachtwoord klopt niet.',
  email_not_confirmed: 'Bevestig eerst je e-mailadres via de link in je mail. Geen mail ontvangen? Kijk ook in je spam of vraag hieronder een nieuwe aan.',
  user_already_exists: 'Er bestaat al een account met dit e-mailadres. Log in of herstel je wachtwoord.',
  email_exists: 'Er bestaat al een account met dit e-mailadres. Log in of herstel je wachtwoord.',
  email_address_invalid: 'Dit e-mailadres kunnen we niet gebruiken. Controleer het of gebruik een ander e-mailadres.',
  validation_failed: 'Controleer je e-mailadres en wachtwoord.',
  weak_password: 'Kies een sterker wachtwoord: minimaal 8 tekens.',
  // The project-wide limit on confirmation e-mails was reached (Supabase's built-in mail server allows only a few per hour).
  over_email_send_rate_limit: 'We kunnen op dit moment geen bevestigingsmail versturen omdat het erg druk is. Probeer het over een kwartier opnieuw. Lukt het dan nog niet? Neem contact met ons op.',
  over_request_rate_limit: 'Te veel pogingen. Probeer het over een paar minuten opnieuw.',
  signup_disabled: 'Een account aanmaken is op dit moment niet mogelijk. Je kunt wel als gast bestellen.',
  email_provider_disabled: 'Een account aanmaken is op dit moment niet mogelijk. Je kunt wel als gast bestellen.',
  otp_expired: 'Deze link is verlopen of al gebruikt. Vraag een nieuwe aan.',
  same_password: 'Kies een ander wachtwoord dan je huidige.',
  user_banned: 'Inloggen is voor dit account niet mogelijk. Neem contact met ons op.',
  // Send Email Hook (our auth-email function → Resend) did not answer in time.
  hook_timeout: 'We konden de e-mail niet op tijd versturen. Probeer het over een paar minuten opnieuw.',
  hook_timeout_after_retry: 'We konden de e-mail niet op tijd versturen. Probeer het over een paar minuten opnieuw.',
};
const AUTH_ERRORS: [RegExp, string][] = [
  [/invalid login credentials/i, AUTH_CODES.invalid_credentials],
  [/email not confirmed/i, AUTH_CODES.email_not_confirmed],
  [/already registered|already exists|already been registered/i, AUTH_CODES.user_already_exists],
  [/email address .* is invalid|invalid email|unable to validate email/i, AUTH_CODES.email_address_invalid],
  [/password should|weak/i, AUTH_CODES.weak_password],
  [/email rate limit/i, AUTH_CODES.over_email_send_rate_limit],
  [/error sending (confirmation|recovery|magic link)? ?e?mail/i, 'We konden de bevestigingsmail niet versturen. Probeer het later opnieuw of neem contact met ons op.'],
  [/rate limit|too many|security purposes/i, AUTH_CODES.over_request_rate_limit],
  [/signups? not allowed|signup.*disabled/i, AUTH_CODES.signup_disabled],
  [/expired|invalid.*(token|otp)|otp.*(expired|invalid)/i, AUTH_CODES.otp_expired],
  [/same.*password|different from the old/i, AUTH_CODES.same_password],
];
function authError(e: { message?: string; status?: number; code?: string } | null | undefined): ApiError {
  const msg = e?.message ?? '';
  if (/fetch|network/i.test(msg)) return new ApiError(0, OFFLINE);
  const text = (e?.code && AUTH_CODES[e.code]) || AUTH_ERRORS.find(([re]) => re.test(msg))?.[1];
  if (!text) console.error('[auth]', e?.status, e?.code, msg);
  return new ApiError(e?.status ?? 400, text ?? 'Er ging iets mis bij het aanmaken of inloggen van je account. Probeer het opnieuw.', e?.code);
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function me() {
  if (!supabaseConfigured) return null;
  const { data } = await supabase.auth.getSession();
  if (!data.session) return null;
  return rpc<any>('get_me');
}

async function authCall(method: string, path: string, b: any): Promise<any> {
  if (!supabaseConfigured) throw new ApiError(503, NOT_CONFIGURED);
  const origin = window.location.origin;
  switch (`${method} ${path}`) {
    case 'GET /auth/me': return { user: await me() };
    case 'POST /auth/login': {
      const email = String(b.email ?? '').trim();
      if (!EMAIL_RE.test(email)) throw new ApiError(400, 'Vul een geldig e-mailadres in.');
      const { error } = await supabase.auth.signInWithPassword({ email, password: String(b.password ?? '') });
      if (error) throw authError(error);
      return { user: await me() };
    }
    case 'POST /auth/register': {
      // Same checks as the form, so the API gives the same Dutch messages whatever calls it.
      const email = String(b.email ?? '').trim();
      if (String(b.name ?? '').trim().length < 2) throw new ApiError(400, 'Vul je naam in.');
      if (!EMAIL_RE.test(email)) throw new ApiError(400, 'Vul een geldig e-mailadres in.');
      if (String(b.password ?? '').length < 8) throw new ApiError(400, 'Je wachtwoord moet minimaal 8 tekens hebben.');
      if (b.passwordConfirm !== undefined && b.passwordConfirm !== b.password) throw new ApiError(400, 'De wachtwoorden komen niet overeen.');
      if (!b.acceptTerms) throw new ApiError(400, 'Ga akkoord met de voorwaarden en het privacybeleid.');
      const { data, error } = await supabase.auth.signUp({
        email, password: String(b.password),
        options: {
          emailRedirectTo: `${origin}/account/verifieren`,
          // Read by the database trigger that creates the profile, customer record and loyalty account.
          data: { name: String(b.name).trim(), phone: String(b.phone ?? '').trim(), birth_date: b.birthDate || null, marketing: !!b.marketing },
        },
      });
      if (error) throw authError(error);
      // With e-mail confirmation ON, Supabase answers an existing address with a user without identities (and no error).
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        throw new ApiError(409, AUTH_CODES.user_already_exists, 'user_already_exists');
      }
      // With confirmation ON there is no session yet; with confirmation OFF the customer is signed in right away.
      return { user: data.session ? await me() : null, needsConfirmation: !data.session, email };
    }
    case 'POST /auth/logout': {
      await supabase.auth.signOut();
      cartToken.clear();
      return { ok: true };
    }
    case 'POST /auth/forgot': {
      const { error } = await supabase.auth.resetPasswordForEmail(String(b.email ?? '').trim(), { redirectTo: `${origin}/wachtwoord-herstellen` });
      // Same answer whether or not the address exists (no account enumeration), except for real errors.
      if (error && !/not found|user/i.test(error.message)) throw authError(error);
      return { ok: true };
    }
    case 'POST /auth/reset': {
      if (String(b.password ?? '').length < 8) throw new ApiError(400, 'Je wachtwoord moet minimaal 8 tekens hebben.');
      if (b.tokenHash) {
        const { error } = await supabase.auth.verifyOtp({ token_hash: String(b.tokenHash), type: 'recovery' });
        if (error) throw authError(error);
      }
      const { data } = await supabase.auth.getSession();
      if (!data.session) throw new ApiError(400, 'Deze link is verlopen of al gebruikt. Vraag een nieuwe aan.');
      const { error } = await supabase.auth.updateUser({ password: String(b.password) });
      if (error) throw authError(error);
      await supabase.auth.signOut();
      return { ok: true };
    }
    case 'POST /auth/verify': {
      if (b.tokenHash) {
        const type = ['signup', 'email', 'email_change', 'invite'].includes(b.type) ? b.type : 'email';
        const { error } = await supabase.auth.verifyOtp({ token_hash: String(b.tokenHash), type });
        if (error) throw authError(error);
        // Welcome e-mail (queued by the database on verification): ask for it now. Best effort, the scheduled job sends it otherwise.
        if (type === 'signup') fn('POST', 'account', '/welcome-mail', {}).catch(() => {});
      } else {
        const { data } = await supabase.auth.getSession();
        if (!data.session) throw new ApiError(400, 'Deze link is verlopen of al gebruikt. Vraag een nieuwe aan.');
      }
      return { ok: true, user: await me() };
    }
    case 'POST /auth/resend-verification': {
      // Signed in (unverified account) or right after signing up / a failed login (not signed in yet): by e-mail address.
      const email = (await me())?.email ?? String(b.email ?? '').trim();
      if (!EMAIL_RE.test(email)) throw new ApiError(400, 'Vul een geldig e-mailadres in.');
      const { error } = await supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo: `${origin}/account/verifieren` } });
      if (error) throw authError(error);
      return { ok: true };
    }
  }
  throw new ApiError(404, 'Niet gevonden.');
}

// ───────── Storage upload (beheerpaneel) ─────────
const BUCKETS: Record<ImageKind, string> = { products: 'product-images', categories: 'category-images', banners: 'promotions', site: 'site-assets' };
async function upload(form: FormData) {
  const file = form.get('file');
  const kind = (String(form.get('kind') ?? 'products') as ImageKind) in BUCKETS ? (String(form.get('kind') ?? 'products') as ImageKind) : 'products';
  if (!(file instanceof File)) throw new ApiError(400, 'Kies een afbeelding.');
  if (!/^image\/(jpeg|png|webp|avif)$/.test(file.type)) throw new ApiError(400, 'Alleen JPG, PNG, WebP of AVIF-afbeeldingen zijn toegestaan.');
  if (file.size > 10 * 1024 * 1024) throw new ApiError(400, 'De afbeelding mag maximaal 10 MB zijn.');
  let img;
  try { img = await prepareImage(file, kind); } catch { throw new ApiError(400, 'Dit bestand kon niet als afbeelding worden gelezen.'); }
  const bucket = BUCKETS[kind];
  const path = `${new Date().getFullYear()}/${crypto.randomUUID()}.${img.ext}`;
  const { error } = await supabase.storage.from(bucket).upload(path, img.blob, { contentType: img.blob.type, cacheControl: '31536000', upsert: false });
  if (error) {
    const m = error.message ?? '';
    if (/row-level security|unauthorized|403/i.test(m)) throw new ApiError(403, 'Je hebt geen rechten om afbeeldingen te uploaden.');
    if (/size|too large|413/i.test(m)) throw new ApiError(400, 'De afbeelding is te groot.');
    if (/fetch|network/i.test(m)) throw new ApiError(0, OFFLINE);
    throw new ApiError(500, 'Uploaden is mislukt. Probeer het opnieuw.');
  }
  const { data } = supabase.storage.from(bucket).getPublicUrl(path);
  return { url: data.publicUrl, width: img.width, height: img.height, hasAlpha: img.hasAlpha };
}

// ───────── Router ─────────
const yes = (v: string | null) => v === '1' || v === 'true';
const int = (v: string | null) => (v && /^\d+$/.test(v) ? Number(v) : null);

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const u = new URL(url, 'http://x');
  const p = u.pathname;
  const sp = u.searchParams;
  const b: any = body ?? {};
  const seg = p.split('/').filter(Boolean);
  const M = method;

  // Auth
  if (seg[0] === 'auth') return authCall(M, p, b);

  // Public catalogue (RPC)
  if (M === 'GET') {
    if (p === '/config') {
      const cfg = await rpc<any>('get_public_config');
      return { ...cfg, payments: { ...cfg.payments, provider: await paymentProvider() } } as T;
    }
    if (p === '/home') return rpc('get_home');
    if (p === '/products') return rpc('list_products', {
      p_category: sp.get('category'), p_q: sp.get('q'), p_deals: yes(sp.get('deals')), p_instock: yes(sp.get('instock')),
      p_points: yes(sp.get('points')), p_bundles: yes(sp.get('bundles')), p_new: yes(sp.get('new')), p_no_age: sp.get('age') === '0',
      p_min: int(sp.get('min')), p_max: int(sp.get('max')), p_sort: sp.get('sort') ?? 'populair', p_limit: int(sp.get('limit')) ?? 60, p_offset: int(sp.get('offset')) ?? 0,
    });
    if (seg[0] === 'products' && seg.length === 2) {
      const r = await rpc<any>('get_product', { p_slug: decodeURIComponent(seg[1]!) });
      if (!r) throw new ApiError(404, 'Dit product bestaat niet (meer).');
      return r;
    }
    if (seg[0] === 'collections' && seg.length === 2) {
      const r = await rpc<any>('get_collection', { p_slug: decodeURIComponent(seg[1]!) });
      if (!r) throw new ApiError(404, 'Deze collectie bestaat niet (meer).');
      return r;
    }
    if (p === '/search/suggest') return rpc('search_suggest', { p_q: sp.get('q') ?? '' });
    if (p === '/image-credits') return { credits: await rpc('get_image_credits') } as T;
    // Signed-in customer's own data (RLS: only their own rows)
    if (p === '/account') {
      const user = await me();
      if (!user) throw new ApiError(401, 'Je bent niet ingelogd.');
      return { user, stats: await rpc('my_account_stats') } as T;
    }
    if (p === '/account/orders') return { orders: await rpc('my_orders') } as T;
    if (p === '/account/points') return rpc('my_points');
    if (p === '/account/addresses') return { addresses: await rpc('my_addresses') } as T;
    if (p === '/account/export') return fn('GET', 'account', '/export');
  }

  // Edge Functions
  if (seg[0] === 'cart') return fn(M, 'cart', p.slice('/cart'.length), M === 'GET' || M === 'DELETE' ? undefined : b);
  if (p === '/checkout/preview') return fn('POST', 'cart', '/preview', b);
  if (p === '/checkout') return fn('POST', 'create-order', '', b, { 'x-idempotency-key': b.idempotencyKey ?? crypto.randomUUID() });
  if (p === '/checkout/availability') return fn('GET', 'create-order', '/availability');
  if (seg[0] === 'orders' && seg.length === 2) return fn('GET', 'get-order', `/${encodeURIComponent(seg[1]!)}${u.search}`);
  if (seg[0] === 'test-payments' && seg.length === 2) return fn(M, 'test-payment', `/${seg[1]}`, M === 'GET' ? undefined : b);
  if (p === '/delivery/check') return fn('POST', 'validate-delivery-area', '', b);
  if (p === '/contact') return fn('POST', 'create-support-ticket', '', b);
  if (p === '/unsubscribe') return fn('POST', 'account', '/unsubscribe', b);
  if (p === '/account' && M === 'DELETE') {
    const r = await fn<T>('DELETE', 'account', '', b);
    await supabase.auth.signOut({ scope: 'local' });
    cartToken.clear();
    return r;
  }
  if (seg[0] === 'account') return fn(M, 'account', p.slice('/account'.length), M === 'GET' ? undefined : b);
  if (seg[0] === 'loyalty' && seg[1] === 'redeem') return fn('POST', 'redeem-loyalty-points', seg[2] === 'cancel' ? '/cancel' : '', b);

  if (seg[0] === 'admin') {
    if (p === '/admin/uploads' && body instanceof FormData) return upload(body) as T;
    if (seg[1] === 'orders' && seg.length === 4 && M === 'POST') {
      if (seg[3] === 'refund') return fn('POST', 'refund-order', `/${seg[2]}`, b, { 'x-idempotency-key': crypto.randomUUID() });
      return fn('POST', 'manage-order-status', `/${seg[2]}/${seg[3]}`, b);
    }
    if (p === '/admin/email/campaign') return fn('POST', 'send-marketing-email', '', b, b.dryRun ? {} : { 'x-idempotency-key': crypto.randomUUID() });
    if (seg[1] === 'jobs' && seg[2]) return fn('POST', seg[2] === 'abandoned-cart' ? 'abandoned-cart' : 'scheduled-jobs', seg[2] === 'abandoned-cart' ? '' : `?job=${seg[2]}`, {});
    return fn(M, 'admin-management', `${p.slice('/admin'.length)}${u.search}`, M === 'GET' ? undefined : b,
      seg[1] === 'customers' && seg[3] === 'points' ? { 'x-idempotency-key': crypto.randomUUID() } : {});
  }
  throw new ApiError(404, 'Niet gevonden.');
}

// Which payment provider is active is a server-side fact (secret keys live in the Edge Function); cached briefly.
let providerCache: { at: number; value: Promise<string | null> } | null = null;
function paymentProvider(): Promise<string | null> {
  if (providerCache && Date.now() - providerCache.at < 120_000) return providerCache.value;
  const value = fn<{ provider: string | null }>('GET', 'create-order', '/availability').then((r) => r.provider).catch(() => null);
  providerCache = { at: Date.now(), value };
  return value;
}

export const api = {
  get: <T = any>(url: string) => request<T>('GET', url),
  post: <T = any>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  put: <T = any>(url: string, body?: unknown) => request<T>('PUT', url, body ?? {}),
  patch: <T = any>(url: string, body?: unknown) => request<T>('PATCH', url, body ?? {}),
  del: <T = any>(url: string, body?: unknown) => request<T>('DELETE', url, body),
};

export const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Downloads a JSON response as a file (AVG data export). */
export async function downloadJson(url: string, filename: string) {
  const data = await api.get(url);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
