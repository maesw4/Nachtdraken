import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z, ZodError, type ZodType } from 'zod';
import { one, q } from '../db.js';
import { env } from '../env.js';
import { badRequest, forbidden, tooMany, unauthorized } from './errors.js';
import { newToken, sha256 } from './security.js';

export interface SessionUser { id: string; email: string; role: 'customer' | 'staff' | 'admin'; name: string; email_verified_at: string | null }
export type Env = { Variables: { user: SessionUser | null } };

export const SESSION_COOKIE = 'nd_sess';
export const CART_COOKIE = 'nd_cart';
const SESSION_DAYS = 30;

export const sessionMiddleware: MiddlewareHandler<Env> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  let user: SessionUser | null = null;
  if (token) {
    user = (await one<SessionUser>(
      `SELECT u.id, u.email, u.role, u.name, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled`, [sha256(token)])) ?? null;
  }
  c.set('user', user);
  await next();
};

/** Same-origin protection for state-changing requests (on top of SameSite=Lax cookies). */
export const csrfMiddleware: MiddlewareHandler<Env> = async (c, next) => {
  const m = c.req.method;
  if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS' && !c.req.path.startsWith('/api/webhooks/')) {
    const origin = c.req.header('origin');
    const allowed = new Set([env.publicUrl, new URL(c.req.url).origin]);
    if (origin && !allowed.has(origin)) throw forbidden('Ongeldige herkomst van het verzoek.');
    if (!origin && c.req.header('x-requested-with') !== 'nachtdraken') throw forbidden('Ongeldig verzoek.');
  }
  await next();
};

export async function startSession(c: Context, userId: string) {
  const token = newToken();
  await q(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '${SESSION_DAYS} days')`, [sha256(token), userId]);
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: env.cookieSecure, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 });
}
export async function endSession(c: Context) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await q(`DELETE FROM sessions WHERE token_hash = $1`, [sha256(token)]);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

export function requireUser(c: Context<Env>): SessionUser {
  const u = c.get('user');
  if (!u) throw unauthorized();
  return u;
}
export function requireStaff(c: Context<Env>): SessionUser {
  const u = requireUser(c);
  if (u.role !== 'staff' && u.role !== 'admin') throw forbidden();
  return u;
}
export function requireAdmin(c: Context<Env>): SessionUser {
  const u = requireUser(c);
  if (u.role !== 'admin') throw forbidden('Alleen beheerders kunnen dit doen.');
  return u;
}

export async function body<T extends ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { throw badRequest('Ongeldige invoer.'); }
  const r = schema.safeParse(raw);
  if (!r.success) throw zodToHttp(r.error);
  return r.data;
}
export function zodToHttp(e: ZodError) {
  const first = e.issues[0];
  return badRequest(first?.message && !first.message.startsWith('Invalid') && !first.message.startsWith('Expected') && !first.message.startsWith('Too') ? first.message : `Controleer het veld "${first?.path.join('.')}".`,
    { fields: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
}

/** Sliding-window rate limit stored in Postgres (works across multiple server instances). */
export async function rateLimit(key: string, max: number, windowSec: number) {
  const n = (await one<{ n: number }>(`SELECT count(*)::int n FROM rate_limits WHERE key = $1 AND created_at > now() - ($2 || ' seconds')::interval`, [key, String(windowSec)]))!.n;
  if (n >= max) throw tooMany();
  await q(`INSERT INTO rate_limits (key) VALUES ($1)`, [key]);
}
export const clientIp = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';

export async function audit(userId: string | null, action: string, entity: string, entityId: string | null, data: object = {}) {
  await q(`INSERT INTO audit_log (user_id, action, entity, entity_id, data) VALUES ($1,$2,$3,$4,$5)`, [userId, action, entity, entityId, JSON.stringify(data)]);
}

// Common zod helpers with Dutch messages
export const zEmail = z.string().trim().toLowerCase().email('Vul een geldig e-mailadres in.').max(200);
export const zPhone = z.string().trim().regex(/^(\+31|0031|0)[1-9][0-9 \-]{7,12}$/, 'Vul een geldig Nederlands telefoonnummer in.');
export const zPassword = z.string().min(8, 'Je wachtwoord moet minimaal 8 tekens hebben.').max(200);
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Vul een geldige datum in.');
export const zUuid = z.string().uuid();
