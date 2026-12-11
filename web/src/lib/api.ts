// Data layer. Pages call api.get('/products'), api.post('/cart/items', …) etc.; this file routes each call to the
// right Supabase service:
//   • public catalogue + the customer's own data → Postgres RPC functions (Row Level Security applies)
//   • sign-up / login / password → Supabase Auth
//   • everything that changes data (cart, checkout, account, beheer) → Supabase Edge Functions
//   • image uploads in the beheerpaneel → Supabase Storage (staff-only bucket policies)
// The browser never talks to the database tables directly and never sees a secret key.
import { supabase, SUPABASE_KEY, SUPABASE_URL, supabaseConfigured } from './supabase';
import { prepareImage, type ImageKind } from './image';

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
const AUTH_ERRORS: [RegExp, string][] = [
  [/invalid login credentials/i, 'E-mailadres of wachtwoord klopt niet.'],
  [/email not confirmed/i, 'Bevestig eerst je e-mailadres via de link in je mail. Geen mail ontvangen? Kijk ook in je spam.'],
  [/already registered|already exists/i, 'Er bestaat al een account met dit e-mailadres. Log in of herstel je wachtwoord.'],
  [/password should be at least|weak/i, 'Kies een sterker wachtwoord (minimaal 8 tekens).'],
  [/rate limit|too many|security purposes/i, 'Te veel pogingen. Probeer het over een paar minuten opnieuw.'],
  [/expired|invalid.*(token|otp)|otp.*(expired|invalid)/i, 'Deze link is verlopen of al gebruikt. Vraag een nieuwe aan.'],
  [/same.*password|different from the old/i, 'Kies een ander wachtwoord dan je huidige.'],
];
function authError(e: { message?: string; status?: number } | null | undefined): ApiError {
  const msg = e?.message ?? '';
  if (/fetch|network/i.test(msg)) return new ApiError(0, OFFLINE);
  const hit = AUTH_ERRORS.find(([re]) => re.test(msg));
  return new ApiError(e?.status ?? 400, hit ? hit[1] : GENERIC);
}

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
      const { error } = await supabase.auth.signInWithPassword({ email: String(b.email ?? '').trim(), password: String(b.password ?? '') });
      if (error) throw authError(error);
      return { user: await me() };
    }
    case 'POST /auth/register': {
      if (String(b.password ?? '').length < 8) throw new ApiError(400, 'Je wachtwoord moet minimaal 8 tekens hebben.');
      if (String(b.name ?? '').trim().length < 2) throw new ApiError(400, 'Vul je naam in.');
      const { data, error } = await supabase.auth.signUp({
        email: String(b.email ?? '').trim(), password: String(b.password),
        options: {
          emailRedirectTo: `${origin}/account/verifieren`,
          // Read by the database trigger that creates the profile, customer record and loyalty account.
          data: { name: String(b.name).trim(), phone: String(b.phone ?? '').trim(), birth_date: b.birthDate || null, marketing: !!b.marketing },
        },
      });
      if (error) throw authError(error);
      return { user: data.session ? await me() : null, needsConfirmation: !data.session, email: b.email };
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
      } else {
        const { data } = await supabase.auth.getSession();
        if (!data.session) throw new ApiError(400, 'Deze link is verlopen of al gebruikt. Vraag een nieuwe aan.');
      }
      return { ok: true, user: await me() };
    }
    case 'POST /auth/resend-verification': {
      const u = await me();
      if (!u) throw new ApiError(401, 'Je bent niet ingelogd.');
      const { error } = await supabase.auth.resend({ type: 'signup', email: u.email, options: { emailRedirectTo: `${origin}/account/verifieren` } });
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
