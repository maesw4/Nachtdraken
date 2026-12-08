import { Hono } from 'hono';
import { z } from 'zod';
import { one, q, tx } from '../db.js';
import { env } from '../env.js';
import { badRequest, conflict, unauthorized, tooMany } from '../lib/errors.js';
import { body, clientIp, endSession, rateLimit, requireUser, startSession, zDate, zEmail, zPassword, type Env } from '../lib/http.js';
import { hashPassword, newToken, sha256, verifyPassword } from '../lib/security.js';
import { getCart } from '../services/cart.js';
import { linkVerifiedGuestProfile, logEvent } from '../services/crm.js';
import { queueEmail } from '../services/email.js';
import { applyPoints } from '../services/loyalty.js';
import { getSettings } from '../services/settings.js';

export const authRoutes = new Hono<Env>();

async function issueToken(userId: string, purpose: 'verify_email' | 'reset_password', hours: number) {
  const t = newToken();
  await q(`INSERT INTO auth_tokens (token_hash, user_id, purpose, expires_at) VALUES ($1,$2,$3, now() + ($4 || ' hours')::interval)`, [sha256(t), userId, purpose, String(hours)]);
  return t;
}

async function sendVerification(user: { id: string; email: string; name: string }, customerId: string | null) {
  const t = await issueToken(user.id, 'verify_email', 72);
  await queueEmail({ templateKey: 'verify_email', to: user.email, customerId, vars: { naam: user.name.split(' ')[0] || 'daar', verifieer_url: `${env.publicUrl}/account/verifieren?token=${t}` }, force: true });
}

export async function meDto(userId: string) {
  const u = await one<any>(`SELECT u.id, u.email, u.name, u.role, u.email_verified_at, u.theme, c.id AS customer_id, c.phone, c.birth_date, c.points_balance, c.marketing_consent
                              FROM users u LEFT JOIN customers c ON c.user_id = u.id WHERE u.id = $1`, [userId]);
  if (!u) return null;
  return { id: u.id, email: u.email, name: u.name, role: u.role, emailVerified: !!u.email_verified_at, phone: u.phone ?? '', birthDate: u.birth_date,
    pointsBalance: u.points_balance ?? 0, marketingConsent: !!u.marketing_consent, theme: (u.theme ?? null) as 'dark' | 'light' | null };
}

authRoutes.get('/me', async (c) => {
  const u = c.get('user');
  return c.json({ user: u ? await meDto(u.id) : null });
});

authRoutes.post('/register', async (c) => {
  await rateLimit(`register:${clientIp(c)}`, 10, 3600);
  const b = await body(c, z.object({
    name: z.string().trim().min(2, 'Vul je naam in.').max(120), email: zEmail, password: zPassword,
    phone: z.string().trim().max(30).default(''), birthDate: zDate.nullable().default(null),
    marketing: z.boolean().default(false), acceptTerms: z.literal(true, { message: 'Ga akkoord met de voorwaarden en het privacybeleid.' }),
  }));
  const exists = await one(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [b.email]);
  if (exists) throw conflict('Er bestaat al een account met dit e-mailadres. Log in of vraag een nieuw wachtwoord aan.', 'email_taken');
  const s = await getSettings();
  const hash = await hashPassword(b.password);
  const { user, customerId } = await tx(async (db) => {
    const user = (await one<any>(`INSERT INTO users (email, password_hash, name) VALUES ($1,$2,$3) RETURNING id, email, name`, [b.email, hash, b.name], db))!;
    const cust = (await one<any>(
      `INSERT INTO customers (user_id, email, name, phone, birth_date, is_guest, marketing_consent, marketing_consent_at, marketing_consent_source)
       VALUES ($1,$2,$3,$4,$5,false,$6, CASE WHEN $6 THEN now() END, CASE WHEN $6 THEN 'registratie' END) RETURNING id`,
      [user.id, b.email, b.name, b.phone, b.birthDate, b.marketing], db))!;
    await logEvent(db, cust.id, 'klant', 'Account aangemaakt');
    if (s.loyalty.enabled && s.loyalty.welcomePoints > 0) {
      await applyPoints(db, { customerId: cust.id, type: 'adjustment', points: s.loyalty.welcomePoints, description: 'Welkomstpunten', key: `welcome:${cust.id}` });
    }
    return { user, customerId: cust.id as string };
  });
  await startSession(c, user.id);
  c.set('user', { ...user, role: 'customer', email_verified_at: null });
  await getCart(c, false); // attach anonymous cart
  await queueEmail({ templateKey: 'welcome', to: user.email, customerId, vars: { naam: b.name.split(' ')[0]!, punten: s.loyalty.welcomePoints, winkel_url: `${env.publicUrl}/winkel` }, dedupeKey: `welcome:${customerId}` });
  await sendVerification(user, customerId);
  return c.json({ user: await meDto(user.id) });
});

authRoutes.post('/login', async (c) => {
  const b = await body(c, z.object({ email: zEmail, password: z.string().min(1).max(200) }));
  const key = `${b.email}|${clientIp(c)}`;
  const recent = (await one<{ n: number }>(`SELECT count(*)::int n FROM login_attempts WHERE key = $1 AND created_at > now() - interval '15 minutes'`, [key]))!.n;
  if (recent >= 8) throw tooMany('Te veel mislukte inlogpogingen. Probeer het over 15 minuten opnieuw.');
  const u = await one<any>(`SELECT id, password_hash, disabled FROM users WHERE lower(email) = lower($1)`, [b.email]);
  const ok = u && !u.disabled && (await verifyPassword(b.password, u.password_hash));
  if (!ok) {
    await q(`INSERT INTO login_attempts (key) VALUES ($1)`, [key]);
    throw unauthorized('E-mailadres of wachtwoord klopt niet.');
  }
  await q(`DELETE FROM login_attempts WHERE key = $1`, [key]);
  await startSession(c, u.id);
  const me = await meDto(u.id);
  c.set('user', { id: u.id, email: me!.email, name: me!.name, role: me!.role, email_verified_at: me!.emailVerified ? 'x' : null });
  if (me!.role === 'customer') await getCart(c, false);
  return c.json({ user: me });
});

authRoutes.post('/logout', async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

authRoutes.post('/verify', async (c) => {
  const b = await body(c, z.object({ token: z.string().min(10).max(200) }));
  const res = await tx(async (db) => {
    const t = await one<any>(`SELECT * FROM auth_tokens WHERE token_hash = $1 AND purpose = 'verify_email' FOR UPDATE`, [sha256(b.token)], db);
    if (!t || t.used_at || new Date(t.expires_at) < new Date()) throw badRequest('Deze verificatielink is ongeldig of verlopen. Vraag een nieuwe aan in je account.');
    await db.query(`UPDATE auth_tokens SET used_at = now() WHERE token_hash = $1`, [t.token_hash]);
    const u = (await one<any>(`UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1 RETURNING id, email`, [t.user_id], db))!;
    const cust = await one<any>(`UPDATE customers SET email_verified = true WHERE user_id = $1 RETURNING id`, [u.id], db);
    let linked = 0;
    if (cust) {
      await logEvent(db, cust.id, 'klant', 'E-mailadres geverifieerd');
      linked = await linkVerifiedGuestProfile(db, cust.id, u.email);
    }
    return { linked };
  });
  return c.json({ ok: true, linkedGuestProfiles: res.linked });
});

authRoutes.post('/resend-verification', async (c) => {
  const u = requireUser(c);
  await rateLimit(`verify:${u.id}`, 3, 3600);
  if (u.email_verified_at) return c.json({ ok: true });
  const cust = await one<any>(`SELECT id FROM customers WHERE user_id = $1`, [u.id]);
  await sendVerification(u, cust?.id ?? null);
  return c.json({ ok: true });
});

authRoutes.post('/forgot', async (c) => {
  const b = await body(c, z.object({ email: zEmail }));
  await rateLimit(`forgot:${clientIp(c)}`, 5, 3600);
  const u = await one<any>(`SELECT id, email, name FROM users WHERE lower(email) = lower($1) AND NOT disabled`, [b.email]);
  if (u) {
    const t = await issueToken(u.id, 'reset_password', 2);
    await queueEmail({ templateKey: 'password_reset', to: u.email, vars: { naam: u.name.split(' ')[0] || 'daar', reset_url: `${env.publicUrl}/wachtwoord-herstellen?token=${t}` }, force: true });
  }
  // Same answer whether or not the account exists (no user enumeration).
  return c.json({ ok: true });
});

authRoutes.post('/reset', async (c) => {
  const b = await body(c, z.object({ token: z.string().min(10).max(200), password: zPassword }));
  const hash = await hashPassword(b.password);
  await tx(async (db) => {
    const t = await one<any>(`SELECT * FROM auth_tokens WHERE token_hash = $1 AND purpose = 'reset_password' FOR UPDATE`, [sha256(b.token)], db);
    if (!t || t.used_at || new Date(t.expires_at) < new Date()) throw badRequest('Deze link is ongeldig of verlopen. Vraag een nieuwe aan.');
    await db.query(`UPDATE auth_tokens SET used_at = now() WHERE token_hash = $1`, [t.token_hash]);
    await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [t.user_id, hash]);
    await db.query(`DELETE FROM sessions WHERE user_id = $1`, [t.user_id]);
  });
  return c.json({ ok: true });
});
