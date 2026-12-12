// HTTP plumbing shared by all Edge Functions: CORS, error handling, Supabase Auth verification,
// role checks (always from public.admin_users — never from the browser), validation, rate limiting, audit log.
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { z, type ZodError, type ZodType } from 'zod';
import { createClient } from '@supabase/supabase-js';
import { one, q } from './db.ts';
import { env } from './env.ts';
import { badRequest, forbidden, HttpError, tooMany, unauthorized } from './errors.ts';
import { safeEqual } from './security.ts';

export interface AuthUser {
  id: string; email: string; name: string; emailVerified: boolean;
  role: 'customer' | 'staff' | 'admin';
}
export type Env = { Variables: { user: AuthUser | null } };

// ───────── CORS ─────────
function allowedOrigin(origin: string | undefined) {
  if (!origin) return null;
  const o = origin.replace(/\/$/, '');
  return o === env.siteUrl || env.allowedOrigins.includes(o) ? o : null;
}
const corsHeaders = 'authorization, x-client-info, apikey, content-type, x-cart-token, x-idempotency-key, x-nd-session';

export const cors: MiddlewareHandler = async (c, next) => {
  const origin = allowedOrigin(c.req.header('origin'));
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: origin ? {
        'access-control-allow-origin': origin, 'access-control-allow-headers': corsHeaders,
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'access-control-max-age': '86400', vary: 'Origin',
      } : { vary: 'Origin' },
    });
  }
  await next();
  if (origin) {
    c.res.headers.set('access-control-allow-origin', origin);
    c.res.headers.set('access-control-expose-headers', 'x-cart-token');
    c.res.headers.append('vary', 'Origin');
  }
  c.res.headers.set('cache-control', 'no-store');
  c.res.headers.set('x-content-type-options', 'nosniff');
};

// ───────── Auth ─────────
const authClient = () => createClient(env.supabaseUrl, env.publicKey || env.secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
export const adminAuth = () => createClient(env.supabaseUrl, env.secretKey, { auth: { persistSession: false, autoRefreshToken: false } }).auth.admin;

const cache = new Map<string, { at: number; user: AuthUser | null }>();

/** Verifies the Supabase access token with Supabase Auth and loads the role from admin_users. */
export async function userFromRequest(req: Request): Promise<AuthUser | null> {
  const h = req.headers.get('authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  // Public/anon keys are not user sessions.
  if (!token || token === env.publicKey || token.startsWith('sb_') || token.split('.').length !== 3) return null;
  const hit = cache.get(token);
  if (hit && Date.now() - hit.at < 30_000) return hit.user;
  const { data, error } = await authClient().auth.getUser(token);
  let user: AuthUser | null = null;
  if (!error && data.user) {
    const row = await one<any>(
      `select a.role, a.active, coalesce(nullif(c.name, ''), p.full_name, '') as name
         from (select $1::uuid as id) u
         left join public.admin_users a on a.user_id = u.id
         left join public.profiles p on p.id = u.id
         left join public.customers c on c.user_id = u.id`, [data.user.id]);
    user = {
      id: data.user.id, email: (data.user.email ?? '').toLowerCase(), name: row?.name ?? '',
      emailVerified: !!data.user.email_confirmed_at,
      role: row?.active ? row.role : 'customer',
    };
  }
  cache.set(token, { at: Date.now(), user });
  if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  return user;
}

export const authMiddleware: MiddlewareHandler<Env> = async (c, next) => {
  c.set('user', await userFromRequest(c.req.raw));
  await next();
};

export function requireUser(c: Context<Env>): AuthUser {
  const u = c.get('user');
  if (!u) throw unauthorized();
  return u;
}
export function requireStaff(c: Context<Env>): AuthUser {
  const u = requireUser(c);
  if (u.role !== 'staff' && u.role !== 'admin') throw forbidden();
  return u;
}
export function requireAdmin(c: Context<Env>): AuthUser {
  const u = requireUser(c);
  if (u.role !== 'admin') throw forbidden('Alleen beheerders kunnen dit doen.');
  return u;
}
/** Scheduled jobs (pg_cron) authenticate with the CRON_SECRET; staff may also trigger them by hand. */
export function requireCronOrStaff(c: Context<Env>) {
  const secret = c.req.header('x-cron-secret') ?? '';
  if (env.cronSecret && secret && safeEqual(secret, env.cronSecret)) return null;
  return requireStaff(c);
}

// ───────── App factory ─────────
/** A Hono app mounted at /<function-name>, with CORS, auth and uniform JSON errors. */
export function createApp(name: string) {
  const app = new Hono<Env>().basePath(`/${name}`);
  app.use('*', cors);
  app.use('*', authMiddleware);
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code, details: err.details }, err.status as any);
    // Never leak internals: log server-side (Supabase function logs) without request bodies or personal data.
    console.error(`[${name}] ${c.req.method} ${new URL(c.req.url).pathname}:`, (err as Error)?.message ?? err);
    return c.json({ error: 'Er ging iets mis aan onze kant. Probeer het opnieuw.' }, 500);
  });
  app.notFound((c) => c.json({ error: 'Niet gevonden.' }, 404));
  return app;
}

// ───────── Validation ─────────
export async function body<T extends ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { throw badRequest('Ongeldige invoer.'); }
  const r = schema.safeParse(raw);
  if (!r.success) throw zodToHttp(r.error);
  return r.data;
}
export function zodToHttp(e: ZodError) {
  const first = e.issues[0];
  const generic = !first?.message || /^(Invalid|Expected|Too|String must|Number must)/.test(first.message);
  return badRequest(generic ? `Controleer het veld "${first?.path.join('.')}".` : first.message,
    { fields: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
}

// ───────── Rate limiting, audit ─────────
/** Sliding-window rate limit stored in Postgres (works across all function instances). */
export async function rateLimit(key: string, max: number, windowSec: number) {
  const n = (await one<{ n: number }>(`select count(*)::int n from public.rate_limits where key = $1 and created_at > now() - make_interval(secs => $2)`, [key, windowSec]))!.n;
  if (n >= max) throw tooMany();
  await q(`insert into public.rate_limits (key) values ($1)`, [key]);
}
export const clientIp = (c: Context) =>
  c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'onbekend';

export async function audit(userId: string | null, action: string, entity: string, entityId: string | null, data: object = {}) {
  await q(`insert into public.audit_logs (user_id, action, entity, entity_id, data) values ($1,$2,$3,$4,$5)`, [userId, action, entity, entityId, JSON.stringify(data)]);
}

// Common zod helpers with Dutch messages
export const zEmail = z.string().trim().toLowerCase().email('Vul een geldig e-mailadres in.').max(200);
export const zPhone = z.string().trim().regex(/^(\+31|0031|0)[1-9][0-9 \-]{7,12}$/, 'Vul een geldig Nederlands telefoonnummer in.');
export const zPassword = z.string().min(8, 'Je wachtwoord moet minimaal 8 tekens hebben.').max(200);
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Vul een geldige datum in.');
export const zUuid = z.string().uuid();

/** Starts the function. In Supabase (Deno) this serves requests; the local test harness imports the app instead. */
export function serve(app: { fetch: (req: Request) => Response | Promise<Response> }) {
  const d = (globalThis as any).Deno;
  if (d?.serve && !d.__harness) d.serve(app.fetch);
  return app;
}
