// TEST HARNESS — a local stand-in for the Supabase API gateway, used only for automated tests on this machine.
// It is NOT part of the product and is never deployed. It lets the real code run end to end without a Supabase
// project: the real schema/RLS (in local Postgres), the real Edge Function source files, the real frontend.
//
//   /auth/v1/*            minimal GoTrue (Supabase Auth) imitation: signup, password login, refresh, user, verify,
//                         recover, resend, logout, admin users API. Confirmation/recovery e-mails are captured in
//                         memory (GET /__harness/mail) instead of being sent.
//   /rest/v1/rpc/<fn>     PostgREST-style RPC: runs the function AS the caller (role anon/authenticated + JWT claims),
//                         so Row Level Security and grants are enforced by Postgres exactly as in Supabase.
//   /storage/v1/*         upload (RLS-checked insert into storage.objects + bucket size/MIME limits), public read,
//                         delete (service key).
//   /functions/v1/<name>  imports supabase/functions/<name>/index.ts and calls its Hono app.
//
// Differences from real Supabase are listed in TESTING_REPORT.md.
import http from 'node:http';
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const root = path.resolve(import.meta.dirname, '../..');
export const PORT = Number(process.env.HARNESS_PORT ?? 54399);
export const BASE = `http://localhost:${PORT}`;
const DB_URL = process.env.HARNESS_DB_URL ?? 'postgres://nachtdraken:nachtdraken@localhost:5433/nd_supabase';
const JWT_SECRET = 'harness-jwt-secret-not-for-production';
const STORAGE_DIR = path.join(root, '.data/harness-storage');
export const AUTOCONFIRM = process.env.HARNESS_AUTOCONFIRM === '1';
const EMAIL_LIMIT = Number(process.env.HARNESS_EMAIL_LIMIT ?? 0);

// ───────── JWT (HS256) ─────────
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export function signJwt(payload: object) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify(payload));
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}
function verifyJwt(t: string): any | null {
  const [h, p, s] = t.split('.');
  if (!h || !p || !s) return null;
  const exp = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  if (exp.length !== s.length || !crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(s))) return null;
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (claims.exp && claims.exp * 1000 < Date.now()) return null;
  return claims;
}
const now = () => Math.floor(Date.now() / 1000);
// Fixed timestamps so the local dev frontend can keep using the same (harness-only, non-secret) anon key.
export const ANON_KEY = signJwt({ role: 'anon', iss: 'harness', iat: 1767225600, exp: 2082758400 });
export const SERVICE_KEY = signJwt({ role: 'service_role', iss: 'harness', iat: 1767225600, exp: 2082758400 });

// ───────── Environment for the Edge Functions (what Supabase provides + secrets) ─────────
const fnEnv: Record<string, string> = {
  SUPABASE_URL: BASE, SUPABASE_DB_URL: DB_URL, SUPABASE_ANON_KEY: ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  SITE_URL: process.env.HARNESS_SITE_URL ?? 'http://localhost:5173', ALLOWED_ORIGINS: process.env.HARNESS_ORIGINS ?? 'http://localhost:4173,http://localhost:5175,http://localhost:5176',
  ALLOW_TEST_PAYMENTS: 'true', CRON_SECRET: 'harness-cron-secret', EMAIL_FROM: 'Nachtdraken <test@example.invalid>',
  // MOLLIE_API_KEY and RESEND_API_KEY are deliberately empty: payments use the test provider, e-mail is logged.
};
(globalThis as any).Deno = { env: { get: (k: string) => fnEnv[k] ?? process.env[`FN_${k}`] }, __harness: true };

const pool = new pg.Pool({ connectionString: DB_URL, max: 6 });

// ───────── Helpers ─────────
function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', ...cors(), ...headers });
  res.end(data);
}
const cors = () => ({
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',   // like the Supabase gateway for REST/Auth/Storage (functions set their own CORS)
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'access-control-expose-headers': 'x-cart-token',
});
async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
const json = (b: Buffer) => { try { return b.length ? JSON.parse(b.toString()) : {}; } catch { return {}; } };
function bearer(req: http.IncomingMessage) {
  const h = String(req.headers.authorization ?? '');
  return h.startsWith('Bearer ') ? h.slice(7) : '';
}
const hashPw = (pw: string, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
const checkPw = (pw: string, stored: string | null) => {
  if (!stored) return false;
  const [salt] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(hashPw(pw, salt)), Buffer.from(stored));
};

// ───────── Auth (GoTrue imitation) ─────────
export const mailbox: { to: string; type: string; tokenHash: string; link: string; at: number }[] = [];
const refreshTokens = new Map<string, string>();     // refresh token → user id
const otpTokens = new Map<string, { userId: string; type: string }>();

function userJson(u: any) {
  return {
    id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: u.email_confirmed_at,
    confirmed_at: u.email_confirmed_at, app_metadata: { provider: 'email', providers: ['email'], ...(u.raw_app_meta_data ?? {}) },
    user_metadata: u.raw_user_meta_data ?? {},
    // Like Supabase: a real user has its e-mail identity (the obfuscated answer for an existing address has none).
    identities: [{ identity_id: u.id, id: u.id, user_id: u.id, provider: 'email', identity_data: { email: u.email, sub: u.id }, created_at: u.created_at }],
    created_at: u.created_at, updated_at: u.updated_at, is_anonymous: false,
  };
}
async function session(u: any) {
  const access = signJwt({ sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email, iat: now(), exp: now() + 3600,
    app_metadata: u.raw_app_meta_data ?? {}, user_metadata: u.raw_user_meta_data ?? {} });
  const refresh = crypto.randomBytes(24).toString('hex');
  refreshTokens.set(refresh, u.id);
  await pool.query(`update auth.users set last_sign_in_at = now() where id = $1`, [u.id]);
  return { access_token: access, token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600, refresh_token: refresh, user: userJson(u) };
}
const getUser = async (id: string) => (await pool.query(`select * from auth.users where id = $1 and deleted_at is null`, [id])).rows[0];
function issueOtp(u: any, type: string, redirect: string) {
  const tokenHash = crypto.randomBytes(20).toString('hex');
  otpTokens.set(tokenHash, { userId: u.id, type });
  const page = type === 'recovery' ? '/wachtwoord-herstellen' : '/account/verifieren';
  const base = redirect ? new URL(redirect).origin : fnEnv.SITE_URL;
  mailbox.push({ to: u.email, type, tokenHash, link: `${base}${page}?token_hash=${tokenHash}&type=${type}`, at: Date.now() });
}
const authErr = (res: http.ServerResponse, status: number, code: string, msg: string) => send(res, status, { code: status, error_code: code, msg, message: msg });

async function auth(req: http.IncomingMessage, res: http.ServerResponse, u: URL, body: any) {
  const p = u.pathname.replace('/auth/v1', '');
  const m = req.method;
  if (m === 'POST' && p === '/signup') {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!email || String(body.password ?? '').length < 8) return authErr(res, 422, 'weak_password', 'Password should be at least 8 characters.');
    const exists = (await pool.query(`select * from auth.users where lower(email) = $1`, [email])).rows[0];
    if (exists) {
      // Like Supabase with e-mail confirmation on: an obfuscated user, no error (no account enumeration).
      if (!AUTOCONFIRM) return send(res, 200, { ...userJson({ ...exists, id: crypto.randomUUID() }), identities: [] });
      return authErr(res, 422, 'user_already_exists', 'User already registered');
    }
    // HARNESS_EMAIL_LIMIT=n imitates Supabase's built-in mail server: at most n auth e-mails per hour, then 429.
    if (!AUTOCONFIRM && EMAIL_LIMIT && mailbox.filter((m) => Date.now() - m.at < 3600_000).length >= EMAIL_LIMIT) {
      return authErr(res, 429, 'over_email_send_rate_limit', 'email rate limit exceeded');
    }
    const row = (await pool.query(`insert into auth.users (email, encrypted_password, raw_user_meta_data, raw_app_meta_data, email_confirmed_at)
                                   values ($1,$2,$3,'{"provider":"email"}',$4) returning *`,
      [email, hashPw(body.password), JSON.stringify(body.data ?? {}), AUTOCONFIRM ? new Date() : null])).rows[0];
    if (AUTOCONFIRM) return send(res, 200, await session(row));
    issueOtp(row, 'signup', u.searchParams.get('redirect_to') ?? '');
    return send(res, 200, userJson(row));
  }
  if (m === 'POST' && p === '/token') {
    const grant = u.searchParams.get('grant_type');
    if (grant === 'password') {
      const row = (await pool.query(`select * from auth.users where lower(email) = lower($1) and deleted_at is null`, [String(body.email ?? '')])).rows[0];
      if (!row || !checkPw(String(body.password ?? ''), row.encrypted_password)) return authErr(res, 400, 'invalid_credentials', 'Invalid login credentials');
      if (!row.email_confirmed_at) return authErr(res, 400, 'email_not_confirmed', 'Email not confirmed');
      if (row.banned_until && new Date(row.banned_until) > new Date()) return authErr(res, 400, 'user_banned', 'User is banned');
      return send(res, 200, await session(row));
    }
    if (grant === 'refresh_token') {
      const id = refreshTokens.get(String(body.refresh_token ?? ''));
      const row = id ? await getUser(id) : null;
      if (!row) return authErr(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token');
      return send(res, 200, await session(row));
    }
    return authErr(res, 400, 'unsupported_grant_type', 'unsupported grant');
  }
  if (p === '/user') {
    const claims = verifyJwt(bearer(req));
    if (!claims?.sub) return authErr(res, 401, 'bad_jwt', 'invalid JWT');
    const row = await getUser(claims.sub);
    if (!row) return authErr(res, 403, 'user_not_found', 'User from sub claim in JWT does not exist');
    if (m === 'PUT') {
      if (body.password) {
        if (String(body.password).length < 8) return authErr(res, 422, 'weak_password', 'Password should be at least 8 characters.');
        await pool.query(`update auth.users set encrypted_password = $2, updated_at = now() where id = $1`, [row.id, hashPw(body.password)]);
      }
      return send(res, 200, userJson(await getUser(row.id)));
    }
    return send(res, 200, userJson(row));
  }
  if (m === 'POST' && p === '/logout') return send(res, 204, undefined);
  if (m === 'POST' && p === '/recover') {
    const row = (await pool.query(`select * from auth.users where lower(email) = lower($1)`, [String(body.email ?? '')])).rows[0];
    if (row) issueOtp(row, 'recovery', u.searchParams.get('redirect_to') ?? '');
    return send(res, 200, {});
  }
  if (m === 'POST' && p === '/resend') {
    const row = (await pool.query(`select * from auth.users where lower(email) = lower($1)`, [String(body.email ?? '')])).rows[0];
    if (row && !row.email_confirmed_at) issueOtp(row, 'signup', '');
    return send(res, 200, {});
  }
  if (m === 'POST' && p === '/verify') {
    const t = otpTokens.get(String(body.token_hash ?? ''));
    if (!t) return authErr(res, 403, 'otp_expired', 'Email link is invalid or has expired');
    otpTokens.delete(String(body.token_hash));
    if (t.type !== 'recovery') await pool.query(`update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = $1`, [t.userId]);
    return send(res, 200, await session(await getUser(t.userId)));
  }
  // Admin API (secret key only)
  if (p.startsWith('/admin/users')) {
    if (verifyJwt(bearer(req))?.role !== 'service_role') return authErr(res, 403, 'not_admin', 'User not allowed');
    const id = p.split('/')[3];
    if (m === 'POST' && !id) {
      const email = String(body.email ?? '').toLowerCase();
      if ((await pool.query(`select 1 from auth.users where lower(email) = $1`, [email])).rowCount) return authErr(res, 422, 'email_exists', 'A user with this email address has already been registered');
      const row = (await pool.query(`insert into auth.users (email, encrypted_password, raw_user_meta_data, raw_app_meta_data, email_confirmed_at)
                                     values ($1,$2,$3,$4,$5) returning *`, [email, body.password ? hashPw(body.password) : null, JSON.stringify(body.user_metadata ?? {}),
        JSON.stringify({ provider: 'email', ...(body.app_metadata ?? {}) }), body.email_confirm ? new Date() : null])).rows[0];
      return send(res, 200, userJson(row));
    }
    if (m === 'GET' && id) {
      const row = await getUser(id);
      return row ? send(res, 200, userJson(row)) : authErr(res, 404, 'user_not_found', 'User not found');
    }
    if (m === 'PUT' && id) {
      if (body.password) await pool.query(`update auth.users set encrypted_password = $2, updated_at = now() where id = $1`, [id, hashPw(body.password)]);
      const row = await getUser(id);
      return row ? send(res, 200, userJson(row)) : authErr(res, 404, 'user_not_found', 'User not found');
    }
    if (m === 'DELETE' && id) {
      const r = await pool.query(`delete from auth.users where id = $1`, [id]);
      return r.rowCount ? send(res, 200, {}) : authErr(res, 404, 'user_not_found', 'User not found');
    }
  }
  return authErr(res, 404, 'not_found', 'Not found');
}

// ───────── PostgREST RPC ─────────
async function rpc(req: http.IncomingMessage, res: http.ServerResponse, name: string, body: any) {
  const token = bearer(req) || String(req.headers.apikey ?? '');
  const claims = verifyJwt(token);
  if (!claims) return send(res, 401, { code: 'PGRST301', message: 'JWT invalid' });
  const role = claims.role === 'authenticated' ? 'authenticated' : claims.role === 'service_role' ? 'service_role' : 'anon';
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) return send(res, 404, { code: 'PGRST202', message: 'not found' });
  const keys = Object.keys(body ?? {});
  if (keys.some((k) => !/^[a-z_][a-z0-9_]*$/.test(k))) return send(res, 400, { code: 'PGRST100', message: 'bad args' });
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    const args = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
    const r = await c.query(`select public.${name}(${args}) as r`, keys.map((k) => body[k]));
    await c.query('commit');
    return send(res, 200, r.rows[0]?.r ?? null);
  } catch (e: any) {
    await c.query('rollback').catch(() => {});
    const status = e.code === '42501' ? (role === 'anon' ? 401 : 403) : e.code === '42883' ? 404 : 400;
    return send(res, status, { code: e.code === '42883' ? 'PGRST202' : e.code, message: e.message, hint: e.hint ?? null, details: null });
  } finally {
    c.release();
  }
}

/** Runs SQL as a given user, for RLS tests (select from tables like a browser with supabase.from() would). */
export async function asUser<T = any>(userId: string | null, sql: string, params: unknown[] = []): Promise<{ rows?: T[]; error?: string; code?: string }> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${userId ? 'authenticated' : 'anon'}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(userId ? { sub: userId, role: 'authenticated' } : { role: 'anon' })]);
    const r = await c.query(sql, params);
    await c.query('rollback');
    return { rows: r.rows };
  } catch (e: any) {
    await c.query('rollback').catch(() => {});
    return { error: e.message, code: e.code };
  } finally {
    c.release();
  }
}

// ───────── Storage ─────────
async function storage(req: http.IncomingMessage, res: http.ServerResponse, u: URL, raw: Buffer) { // raw may be replaced by the multipart file part
  const p = decodeURIComponent(u.pathname.replace('/storage/v1', ''));
  const pub = /^\/object\/public\/([a-z0-9-]+)\/(.+)$/.exec(p);
  if (pub && req.method === 'GET') {
    const f = path.join(STORAGE_DIR, pub[1]!, pub[2]!);
    const row = (await pool.query(`select o.metadata from storage.objects o join storage.buckets b on b.id = o.bucket_id where o.bucket_id = $1 and o.name = $2 and b.public`, [pub[1], pub[2]])).rows[0];
    if (!row || !existsSync(f)) return send(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
    res.writeHead(200, { 'content-type': row.metadata?.mimetype ?? 'application/octet-stream', ...cors() });
    return res.end(readFileSync(f));
  }
  const up = /^\/object\/([a-z0-9-]+)\/(.+)$/.exec(p);
  if (up && req.method === 'POST') {
    const [, bucket, name] = up;
    const claims = verifyJwt(bearer(req));
    if (!claims) return send(res, 400, { statusCode: '403', error: 'Unauthorized', message: 'Invalid JWT' });
    const b = (await pool.query(`select * from storage.buckets where id = $1`, [bucket])).rows[0];
    if (!b) return send(res, 400, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
    let type = String(req.headers['content-type'] ?? '').split(';')[0]!;
    if (type === 'multipart/form-data') {
      // supabase-js sends Blob bodies as multipart (field '' = the file); real Storage takes the part's type.
      const fd = await new Response(new Uint8Array(raw), { headers: { 'content-type': String(req.headers['content-type']) } }).formData();
      const file = [...fd.values()].find((v): v is File => typeof v !== 'string');
      if (!file) return send(res, 400, { statusCode: '400', error: 'Bad Request', message: 'No file in form data' });
      type = file.type || 'application/octet-stream';
      raw = Buffer.from(await file.arrayBuffer());
    }
    if (b.allowed_mime_types && !b.allowed_mime_types.includes(type)) return send(res, 400, { statusCode: '415', error: 'invalid_mime_type', message: `mime type ${type} is not supported` });
    if (b.file_size_limit && raw.length > Number(b.file_size_limit)) return send(res, 400, { statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' });
    const c = await pool.connect();
    try {
      await c.query('begin');
      if (claims.role !== 'service_role') {
        await c.query(`set local role ${claims.role === 'authenticated' ? 'authenticated' : 'anon'}`);
        await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      }
      await c.query(`insert into storage.objects (bucket_id, name, owner, metadata) values ($1,$2,$3,$4)`,
        [bucket, name, claims.sub ?? null, JSON.stringify({ mimetype: type, size: raw.length })]);
      await c.query('commit');
    } catch (e: any) {
      await c.query('rollback').catch(() => {});
      const rls = /row-level security/i.test(e.message);
      return send(res, 400, { statusCode: rls ? '403' : '409', error: rls ? 'Unauthorized' : 'Duplicate', message: rls ? 'new row violates row-level security policy' : e.message });
    } finally { c.release(); }
    mkdirSync(path.dirname(path.join(STORAGE_DIR, bucket!, name!)), { recursive: true });
    writeFileSync(path.join(STORAGE_DIR, bucket!, name!), raw);
    return send(res, 200, { Key: `${bucket}/${name}`, Id: crypto.randomUUID() });
  }
  const del = /^\/object\/([a-z0-9-]+)$/.exec(p);
  if (del && req.method === 'DELETE') {
    const claims = verifyJwt(bearer(req));
    if (claims?.role !== 'service_role') return send(res, 400, { statusCode: '403', error: 'Unauthorized', message: 'not allowed' });
    const prefixes: string[] = json(raw).prefixes ?? [];
    const r = await pool.query(`delete from storage.objects where bucket_id = $1 and name = any($2) returning name`, [del[1], prefixes]);
    for (const row of r.rows) rmSync(path.join(STORAGE_DIR, del[1]!, row.name), { force: true });
    return send(res, 200, r.rows.map((x) => ({ name: x.name })));
  }
  return send(res, 404, { message: 'not found' });
}

// ───────── Edge Functions ─────────
const apps = new Map<string, any>();
async function loadFn(name: string) {
  if (!/^[a-z0-9-]+$/.test(name)) return null;
  if (apps.has(name)) return apps.get(name);
  const file = path.join(root, 'supabase/functions', name, 'index.ts');
  if (!existsSync(file)) return null;
  const mod = await import(file);
  apps.set(name, mod.default);
  return mod.default;
}
async function functions(req: http.IncomingMessage, res: http.ServerResponse, u: URL, raw: Buffer) {
  const rest = u.pathname.replace('/functions/v1', '');
  const name = rest.split('/')[1] ?? '';
  const app = await loadFn(name);
  if (!app) return send(res, 404, { error: 'Function not found' });
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const r: Response = await app.fetch(new Request(`http://edge${rest}${u.search}`, {
    method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : raw,
  }));
  const out: Record<string, string> = {};
  r.headers.forEach((v, k) => { out[k] = v; });
  res.writeHead(r.status, out);
  res.end(Buffer.from(await r.arrayBuffer()));
}

// ───────── Server ─────────
export function startGateway(port = PORT): Promise<http.Server> {
  mkdirSync(STORAGE_DIR, { recursive: true });
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url ?? '/', BASE);
      if (req.method === 'OPTIONS' && !u.pathname.startsWith('/functions/')) { res.writeHead(204, cors()); return res.end(); }
      const raw = await readBody(req);
      if (u.pathname.startsWith('/auth/v1/')) return await auth(req, res, u, json(raw));
      if (u.pathname.startsWith('/rest/v1/rpc/')) return await rpc(req, res, u.pathname.slice('/rest/v1/rpc/'.length), json(raw));
      if (u.pathname.startsWith('/storage/v1/')) return await storage(req, res, u, raw);
      if (u.pathname.startsWith('/functions/v1/')) return await functions(req, res, u, raw);
      if (u.pathname === '/__harness/mail') return send(res, 200, mailbox);
      if (u.pathname === '/__harness/keys') return send(res, 200, { anon: ANON_KEY });
      send(res, 404, { message: 'not found' });
    } catch (e: any) {
      console.error('[gateway]', e?.stack ?? e);
      if (!res.headersSent) send(res, 500, { message: 'gateway error' });
    }
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}
export const closePool = () => pool.end();

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  await startGateway();
  console.log(`Supabase test gateway on ${BASE} (autoconfirm: ${AUTOCONFIRM})`);
  console.log(`VITE_SUPABASE_URL=${BASE}\nVITE_SUPABASE_PUBLISHABLE_KEY=${ANON_KEY}`);
}
