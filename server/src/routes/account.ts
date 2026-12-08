import { Hono } from 'hono';
import { z } from 'zod';
import { one, q, tx } from '../db.js';
import { badRequest, notFound, unauthorized } from '../lib/errors.js';
import { body, endSession, requireUser, zDate, zPassword, type Env } from '../lib/http.js';
import { hashPassword, verifyPassword } from '../lib/security.js';
import { getCart, ensureCustomerForUser } from '../services/cart.js';
import { lookupAddress } from '../services/delivery.js';
import { logEvent } from '../services/crm.js';
import { STATUS_LABELS } from '../services/orders.js';
import { meDto } from './auth.js';

export const accountRoutes = new Hono<Env>();

async function myCustomer(c: any) {
  const u = requireUser(c);
  return { user: u, customerId: await ensureCustomerForUser(u) };
}

accountRoutes.get('/', async (c) => {
  const { user, customerId } = await myCustomer(c);
  const st = await one<any>(`SELECT * FROM customer_stats WHERE customer_id = $1`, [customerId]);
  return c.json({ user: await meDto(user.id), stats: { orderCount: st?.order_count ?? 0, totalSpentCents: st?.total_spent_cents ?? 0 } });
});

// Theme preference (synced across devices for signed-in users)
accountRoutes.put('/theme', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ theme: z.enum(['dark', 'light']) }));
  await one(`UPDATE users SET theme = $2 WHERE id = $1 RETURNING id`, [u.id, b.theme]);
  return c.json({ ok: true, theme: b.theme });
});

accountRoutes.patch('/', async (c) => {
  const { user, customerId } = await myCustomer(c);
  const b = await body(c, z.object({
    name: z.string().trim().min(2, 'Vul je naam in.').max(120).optional(),
    phone: z.string().trim().max(30).optional(),
    birthDate: zDate.nullable().optional(),
    marketingConsent: z.boolean().optional(),
  }));
  await tx(async (db) => {
    if (b.name) await db.query(`UPDATE users SET name = $2 WHERE id = $1`, [user.id, b.name]);
    const prev = (await one<any>(`SELECT marketing_consent FROM customers WHERE id = $1`, [customerId], db))!;
    await db.query(`UPDATE customers SET name = coalesce($2, name), phone = coalesce($3, phone),
                      birth_date = CASE WHEN $4::boolean THEN $5::date ELSE birth_date END, updated_at = now() WHERE id = $1`,
      [customerId, b.name ?? null, b.phone ?? null, b.birthDate !== undefined, b.birthDate ?? null]);
    if (b.marketingConsent !== undefined && b.marketingConsent !== prev.marketing_consent) {
      await db.query(`UPDATE customers SET marketing_consent = $2, marketing_consent_at = now(), marketing_consent_source = 'account' WHERE id = $1`, [customerId, b.marketingConsent]);
      await logEvent(db, customerId, 'toestemming', b.marketingConsent ? 'Aangemeld voor nieuws en aanbiedingen' : 'Afgemeld voor nieuws en aanbiedingen');
    }
  });
  return c.json({ user: await meDto(user.id) });
});

accountRoutes.post('/password', async (c) => {
  const user = requireUser(c);
  const b = await body(c, z.object({ current: z.string().min(1), password: zPassword }));
  const u = (await one<any>(`SELECT password_hash FROM users WHERE id = $1`, [user.id]))!;
  if (!(await verifyPassword(b.current, u.password_hash))) throw unauthorized('Je huidige wachtwoord klopt niet.');
  await q(`UPDATE users SET password_hash = $2 WHERE id = $1`, [user.id, await hashPassword(b.password)]);
  return c.json({ ok: true });
});

accountRoutes.get('/orders', async (c) => {
  const { customerId } = await myCustomer(c);
  const rows = await q<any>(`SELECT o.number, o.status, o.payment_status, o.total_cents, o.created_at, o.points_to_earn,
                                  (SELECT count(*)::int FROM order_items i WHERE i.order_id = o.id) AS item_count
                             FROM orders o WHERE o.customer_id = $1 ORDER BY o.created_at DESC LIMIT 100`, [customerId]);
  return c.json({ orders: rows.map((r) => ({ ...r, statusLabel: STATUS_LABELS[r.status] })) });
});

accountRoutes.post('/orders/:number/reorder', async (c) => {
  const { customerId } = await myCustomer(c);
  const o = await one<any>(`SELECT id FROM orders WHERE number = $1 AND customer_id = $2`, [c.req.param('number'), customerId]);
  if (!o) throw notFound('Bestelling niet gevonden.');
  const cart = (await getCart(c, true))!;
  const items = await q<any>(`SELECT oi.product_id, oi.qty FROM order_items oi JOIN products p ON p.id = oi.product_id
                               WHERE oi.order_id = $1 AND p.deleted_at IS NULL AND p.available`, [o.id]);
  for (const i of items) {
    await q(`INSERT INTO cart_items (cart_id, product_id, qty) VALUES ($1,$2,$3)
             ON CONFLICT (cart_id, product_id) DO UPDATE SET qty = least(99, cart_items.qty + EXCLUDED.qty)`, [cart.id, i.product_id, i.qty]);
  }
  await q(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cart.id]);
  return c.json({ added: items.length });
});

accountRoutes.post('/orders/:number/review', async (c) => {
  const { customerId } = await myCustomer(c);
  const b = await body(c, z.object({ rating: z.number().int().min(1).max(5), body: z.string().trim().min(5, 'Schrijf iets meer.').max(1000) }));
  const o = await one<any>(`SELECT id, city, contact_name FROM orders WHERE number = $1 AND customer_id = $2 AND status = 'delivered'`, [c.req.param('number'), customerId]);
  if (!o) throw badRequest('Je kunt alleen een bezorgde bestelling beoordelen.');
  const dup = await one(`SELECT 1 FROM reviews WHERE order_id = $1`, [o.id]);
  if (dup) throw badRequest('Je hebt deze bestelling al beoordeeld.');
  await q(`INSERT INTO reviews (author, city, rating, body, order_id, customer_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [o.contact_name.split(' ')[0], o.city, b.rating, b.body, o.id, customerId]);
  return c.json({ ok: true });
});

accountRoutes.get('/points', async (c) => {
  const { customerId } = await myCustomer(c);
  const cu = (await one<any>(`SELECT points_balance FROM customers WHERE id = $1`, [customerId]))!;
  const txs = await q(`SELECT t.type, t.points, t.description, t.created_at, o.number AS order_number
                         FROM points_transactions t LEFT JOIN orders o ON o.id = t.order_id
                        WHERE t.customer_id = $1 ORDER BY t.created_at DESC, t.id DESC LIMIT 200`, [customerId]);
  const pending = (await one<any>(`SELECT coalesce(sum(points_to_earn),0)::int n FROM orders WHERE customer_id = $1 AND payment_status = 'paid'
                                     AND status IN ('new','preparing','ready','out_for_delivery')`, [customerId]))!.n;
  const rewards = await q(`SELECT id, name, points_cost, discount_cents FROM loyalty_rewards WHERE active ORDER BY points_cost`);
  return c.json({ balance: cu.points_balance, pending, transactions: txs, rewards });
});

// ── Addresses ──
const addrSchema = z.object({
  label: z.string().trim().min(1).max(40).default('Thuis'), postcode: z.string(), houseNumber: z.string(), addition: z.string().default(''),
  instructions: z.string().trim().max(500).default(''), isDefault: z.boolean().default(false),
});
accountRoutes.get('/addresses', async (c) => {
  const { customerId } = await myCustomer(c);
  return c.json({ addresses: await q(`SELECT * FROM addresses WHERE customer_id = $1 ORDER BY is_default DESC, created_at`, [customerId]) });
});
accountRoutes.post('/addresses', async (c) => {
  const { customerId } = await myCustomer(c);
  const b = await body(c, addrSchema);
  const a = await lookupAddress(b.postcode, b.houseNumber, b.addition);
  if (!a) throw badRequest('Dit adres kunnen we niet vinden.');
  await tx(async (db) => {
    const first = !(await one(`SELECT 1 FROM addresses WHERE customer_id = $1`, [customerId], db));
    if (b.isDefault) await db.query(`UPDATE addresses SET is_default = false WHERE customer_id = $1`, [customerId]);
    await db.query(`INSERT INTO addresses (customer_id, label, postcode, house_number, addition, street, city, lat, lng, instructions, is_default)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [customerId, b.label, a.postcode, a.houseNumber, a.addition, a.street, a.city, a.lat, a.lng, b.instructions, b.isDefault || first]);
  });
  return c.json({ ok: true });
});
accountRoutes.delete('/addresses/:id', async (c) => {
  const { customerId } = await myCustomer(c);
  await q(`DELETE FROM addresses WHERE id = $1 AND customer_id = $2`, [c.req.param('id'), customerId]);
  return c.json({ ok: true });
});
accountRoutes.post('/addresses/:id/default', async (c) => {
  const { customerId } = await myCustomer(c);
  await tx(async (db) => {
    await db.query(`UPDATE addresses SET is_default = (id = $2) WHERE customer_id = $1`, [customerId, c.req.param('id')]);
  });
  return c.json({ ok: true });
});

// ── GDPR: data export + account deletion ──
accountRoutes.get('/export', async (c) => {
  const { user, customerId } = await myCustomer(c);
  const data = {
    account: await meDto(user.id),
    adressen: await q(`SELECT label, postcode, house_number, addition, street, city, instructions FROM addresses WHERE customer_id = $1`, [customerId]),
    bestellingen: await q(`SELECT number, status, total_cents, created_at, street, house_number, postcode, city FROM orders WHERE customer_id = $1`, [customerId]),
    spaarpunten: await q(`SELECT type, points, description, created_at FROM points_transactions WHERE customer_id = $1`, [customerId]),
    klantvragen: await q(`SELECT number, subject, status, created_at FROM support_tickets WHERE customer_id = $1`, [customerId]),
  };
  c.header('content-disposition', 'attachment; filename="nachtdraken-mijn-gegevens.json"');
  return c.json(data);
});

accountRoutes.delete('/', async (c) => {
  const user = requireUser(c);
  if (user.role !== 'customer') throw badRequest('Medewerkersaccounts worden via het beheerpaneel verwijderd.');
  const b = await body(c, z.object({ password: z.string().min(1) }));
  const u = (await one<any>(`SELECT password_hash FROM users WHERE id = $1`, [user.id]))!;
  if (!(await verifyPassword(b.password, u.password_hash))) throw unauthorized('Je wachtwoord klopt niet.');
  await tx(async (db) => {
    const cust = await one<any>(`SELECT id FROM customers WHERE user_id = $1`, [user.id], db);
    // Orders are kept (fiscal retention: 7 years) but personal profile data is removed.
    if (cust) {
      await db.query(`DELETE FROM addresses WHERE customer_id = $1`, [cust.id]);
      await db.query(`UPDATE customers SET user_id = NULL, name = 'Verwijderd account', phone = '', birth_date = NULL, email = 'verwijderd+' || id || '@nachtdraken.invalid',
                        marketing_consent = false, status = 'geblokkeerd', updated_at = now() WHERE id = $1`, [cust.id]);
      await logEvent(db, cust.id, 'klant', 'Account verwijderd op verzoek van klant');
    }
    await db.query(`DELETE FROM users WHERE id = $1`, [user.id]);
  });
  await endSession(c);
  return c.json({ ok: true });
});
