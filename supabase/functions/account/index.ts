// account — changes to a signed-in customer's own data. Reading happens through RLS-protected RPCs
// (get_me, my_orders, my_points, my_addresses); everything that writes goes through here.
//   PATCH  /account                          { name?, phone?, birthDate?, marketingConsent? }
//   PUT    /account/theme                    { theme }
//   POST   /account/password                 { current, password }   (current password is checked with Supabase Auth)
//   POST   /account/orders/:number/reorder   → puts the available items of an earlier order back in the cart
//   POST   /account/orders/:number/review    { rating, body }
//   POST   /account/addresses                { label, postcode, houseNumber, addition, instructions, isDefault }
//   DELETE /account/addresses/:id
//   POST   /account/addresses/:id/default
//   GET    /account/export                   → all personal data as JSON (AVG/GDPR art. 15 + 20)
//   DELETE /account                          { password }   (AVG/GDPR art. 17; orders are kept anonymised for the tax retention period)
//   POST   /account/welcome-mail                 sends the (already queued) welcome e-mail right after verification
//   POST   /account/unsubscribe              { token }      marketing opt-out from the link in an e-mail (no login)
//   POST   /account/unsubscribe/one-click?token=…           RFC 8058 one-click unsubscribe (mail clients)
import { z } from 'zod';
import { createClient } from '@supabase/supabase-js';
import { one, pool, q, tx } from '../_shared/db.ts';
import { badRequest, forbidden, HttpError, notFound, unauthorized } from '../_shared/errors.ts';
import { adminAuth, audit, body, clientIp, createApp, rateLimit, requireUser, serve, zDate, zPassword, zUuid, type Env } from '../_shared/http.ts';
import { ensureCustomerForUser, logEvent } from '../_shared/crm.ts';
import { getCart, issuedToken } from '../_shared/cart.ts';
import { GeocoderUnavailable, lookupAddress } from '../_shared/delivery.ts';
import { cancelRedemption } from '../_shared/loyalty.ts';
import { env } from '../_shared/env.ts';
import { sendSoon } from '../_shared/email.ts';
import type { Context } from 'hono';

const app = createApp('account');

async function me(c: Context<Env>) {
  const user = requireUser(c);
  return { user, customerId: await ensureCustomerForUser(user) };
}

/** Checks a password against Supabase Auth without creating a lasting session in the browser. */
async function passwordOk(email: string, password: string) {
  const client = createClient(env.supabaseUrl, env.publicKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) return false;
  await client.auth.signOut({ scope: 'local' }).catch(() => {});
  return true;
}

app.patch('/', async (c) => {
  const { user, customerId } = await me(c);
  const b = await body(c, z.object({
    name: z.string().trim().min(2, 'Vul je naam in.').max(120).optional(),
    phone: z.string().trim().max(30).optional(),
    birthDate: zDate.nullable().optional(),
    marketingConsent: z.boolean().optional(),
  }));
  await tx(async (db) => {
    if (b.name) await db.query(`update profiles set full_name = $2 where id = $1`, [user.id, b.name]);
    const prev = (await one<any>(`select marketing_consent from customers where id = $1 for update`, [customerId], db))!;
    await db.query(`update customers set name = coalesce($2, name), phone = coalesce($3, phone),
                      birth_date = case when $4::boolean then $5::date else birth_date end where id = $1`,
      [customerId, b.name ?? null, b.phone ?? null, b.birthDate !== undefined, b.birthDate ?? null]);
    if (b.marketingConsent !== undefined && b.marketingConsent !== prev.marketing_consent) {
      await db.query(`update customers set marketing_consent = $2, marketing_consent_at = now(), marketing_consent_source = 'account' where id = $1`, [customerId, b.marketingConsent]);
      await logEvent(db, customerId, 'toestemming', b.marketingConsent ? 'Aangemeld voor nieuws en aanbiedingen' : 'Afgemeld voor nieuws en aanbiedingen');
    }
  });
  return c.json({ ok: true });
});

app.put('/theme', async (c) => {
  const u = requireUser(c);
  const b = await body(c, z.object({ theme: z.enum(['dark', 'light']) }));
  await q(`update profiles set theme = $2 where id = $1`, [u.id, b.theme]);
  return c.json({ ok: true, theme: b.theme });
});

app.post('/password', async (c) => {
  const user = requireUser(c);
  await rateLimit(`password:${user.id}`, 5, 900);
  const b = await body(c, z.object({ current: z.string().min(1, 'Vul je huidige wachtwoord in.'), password: zPassword }));
  if (!(await passwordOk(user.email, b.current))) throw unauthorized('Je huidige wachtwoord klopt niet.');
  const { error } = await adminAuth().updateUserById(user.id, { password: b.password });
  if (error) throw badRequest(error.message.includes('weak') || error.message.includes('Password') ? 'Kies een sterker wachtwoord.' : 'Je wachtwoord kon niet worden gewijzigd.');
  return c.json({ ok: true });
});

// The welcome e-mail is queued by the database when the address is verified (once per customer). The scheduled
// e-mail job sends it within a minute anyway; the verification page calls this so it arrives straight away.
// Sends nothing new: it only processes this customer's own queued welcome message.
app.post('/welcome-mail', async (c) => {
  const user = requireUser(c);
  await rateLimit(`welcome-mail:${user.id}`, 5, 3600);
  const m = await one<{ id: string }>(`select m.id from email_logs m join customers cu on cu.id = m.customer_id
                                        where cu.user_id = $1 and m.template_key = 'welcome' and m.status = 'queued'`, [user.id]);
  if (m) await sendSoon([m.id]);
  return c.json({ ok: true, sent: !!m });
});

app.post('/orders/:number/reorder', async (c) => {
  const { customerId } = await me(c);
  const o = await one<any>(`select id from orders where number = $1 and customer_id = $2`, [c.req.param('number'), customerId]);
  if (!o) throw notFound('Bestelling niet gevonden.');
  const cart = (await getCart(c, true))!;
  const items = await q<any>(`select oi.product_id, oi.qty, p.stock from order_items oi join products p on p.id = oi.product_id
                               where oi.order_id = $1 and p.deleted_at is null and p.available and oi.product_id is not null`, [o.id]);
  let added = 0;
  for (const i of items) {
    if (i.stock != null && i.stock <= 0) continue;
    await q(`insert into cart_items (cart_id, product_id, qty) values ($1,$2,$3)
             on conflict (cart_id, product_id) do update set qty = least(99, cart_items.qty + excluded.qty)`, [cart.id, i.product_id, i.stock != null ? Math.min(i.qty, i.stock) : i.qty]);
    added++;
  }
  await q(`update shopping_carts set updated_at = now() where id = $1`, [cart.id]);
  return c.json({ added, cartToken: issuedToken(c) ?? null });
});

app.post('/orders/:number/review', async (c) => {
  const { customerId } = await me(c);
  const b = await body(c, z.object({ rating: z.number().int().min(1).max(5), body: z.string().trim().min(5, 'Schrijf iets meer.').max(1000) }));
  const o = await one<any>(`select id, city, contact_name from orders where number = $1 and customer_id = $2 and status = 'delivered'`, [c.req.param('number'), customerId]);
  if (!o) throw badRequest('Je kunt alleen een bezorgde bestelling beoordelen.');
  const r = await one(`insert into reviews (author, city, rating, body, order_id, customer_id) values ($1,$2,$3,$4,$5,$6)
                       on conflict (order_id) do nothing returning id`, [o.contact_name.split(' ')[0], o.city, b.rating, b.body, o.id, customerId]);
  if (!r) throw badRequest('Je hebt deze bestelling al beoordeeld.');
  return c.json({ ok: true });
});

// ── Addresses (validated against the national address register) ──
const addrSchema = z.object({
  label: z.string().trim().min(1).max(40).default('Thuis'), postcode: z.string().max(10), houseNumber: z.string().max(10), addition: z.string().max(10).default(''),
  instructions: z.string().trim().max(500).default(''), isDefault: z.boolean().default(false),
});
app.post('/addresses', async (c) => {
  const { customerId } = await me(c);
  const b = await body(c, addrSchema);
  let a;
  try { a = await lookupAddress(b.postcode, b.houseNumber, b.addition); } catch (e) {
    if (e instanceof GeocoderUnavailable) throw new HttpError(503, e.message, 'geocoder');
    throw e;
  }
  if (!a) throw badRequest('Dit adres kunnen we niet vinden. Controleer je postcode en huisnummer.');
  const n = (await one<{ n: number }>(`select count(*)::int n from addresses where customer_id = $1`, [customerId]))!.n;
  if (n >= 10) throw badRequest('Je kunt maximaal 10 adressen bewaren.');
  await tx(async (db) => {
    if (b.isDefault || n === 0) await db.query(`update addresses set is_default = false where customer_id = $1`, [customerId]);
    await db.query(`insert into addresses (customer_id, label, postcode, house_number, addition, street, city, lat, lng, instructions, is_default)
                    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [customerId, b.label, a.postcode, a.houseNumber, a.addition, a.street, a.city, a.lat, a.lng, b.instructions, b.isDefault || n === 0]);
  });
  return c.json({ ok: true });
});
app.delete('/addresses/:id', async (c) => {
  const { customerId } = await me(c);
  const id = zUuid.safeParse(c.req.param('id'));
  if (!id.success) throw notFound('Adres niet gevonden.');
  const r = await one(`delete from addresses where id = $1 and customer_id = $2 returning id`, [id.data, customerId]);
  if (!r) throw notFound('Adres niet gevonden.');
  return c.json({ ok: true });
});
app.post('/addresses/:id/default', async (c) => {
  const { customerId } = await me(c);
  const id = zUuid.safeParse(c.req.param('id'));
  if (!id.success || !(await one(`select 1 from addresses where id = $1 and customer_id = $2`, [id.data, customerId]))) throw notFound('Adres niet gevonden.');
  await q(`update addresses set is_default = (id = $2) where customer_id = $1`, [customerId, id.data]);
  return c.json({ ok: true });
});

// ── AVG/GDPR ──
app.get('/export', async (c) => {
  const { user, customerId } = await me(c);
  await rateLimit(`export:${user.id}`, 5, 3600);
  const data = {
    account: await one(`select c.email, c.name, c.phone, c.birth_date, c.marketing_consent, c.marketing_consent_at, c.created_at, p.theme
                          from customers c left join profiles p on p.id = c.user_id where c.id = $1`, [customerId]),
    adressen: await q(`select label, postcode, house_number, addition, street, city, instructions from addresses where customer_id = $1`, [customerId]),
    bestellingen: await q(`select number, status, total_cents, created_at, street, house_number, postcode, city,
                                  (select json_agg(json_build_object('product', name, 'aantal', qty, 'bedrag_cent', line_total_cents)) from order_items i where i.order_id = o.id) as artikelen
                             from orders o where customer_id = $1 order by created_at`, [customerId]),
    spaarpunten: await q(`select type, points, balance_after, description, created_at from loyalty_transactions where customer_id = $1 order by created_at`, [customerId]),
    klantvragen: await q(`select t.number, t.subject, t.status, t.created_at,
                                 (select json_agg(json_build_object('van', case when m.from_staff then 'Nachtdraken' else 'jij' end, 'bericht', m.body, 'datum', m.created_at) order by m.created_at)
                                    from support_messages m where m.ticket_id = t.id) as berichten
                            from support_tickets t where customer_id = $1`, [customerId]),
    beoordelingen: await q(`select rating, body, created_at from reviews where customer_id = $1`, [customerId]),
  };
  c.header('content-disposition', 'attachment; filename="nachtdraken-mijn-gegevens.json"');
  return c.json(data);
});

app.delete('/', async (c) => {
  const user = requireUser(c);
  if (user.role !== 'customer') throw forbidden('Medewerkersaccounts worden via het beheerpaneel verwijderd.');
  await rateLimit(`delete-account:${user.id}`, 5, 900);
  const b = await body(c, z.object({ password: z.string().min(1, 'Vul je wachtwoord in.') }));
  if (!(await passwordOk(user.email, b.password))) throw unauthorized('Je wachtwoord klopt niet.');
  const open = await one(`select 1 from orders o join customers c on c.id = o.customer_id where c.user_id = $1
                           and o.status in ('new','preparing','ready','out_for_delivery') and o.payment_status = 'paid'`, [user.id]);
  if (open) throw badRequest('Je hebt nog een bestelling onderweg. Verwijder je account nadat deze is afgerond.');
  await tx(async (db) => {
    const cust = await one<any>(`select id from customers where user_id = $1`, [user.id], db);
    if (cust) {
      // Unused vouchers go back first so the ledger stays consistent; then personal data is removed.
      const reds = await q<any>(`select id from loyalty_redemptions where customer_id = $1 and status = 'active'`, [cust.id], db);
      for (const r of reds) await cancelRedemption(db, cust.id, r.id, 'Account verwijderd');
      await db.query(`delete from addresses where customer_id = $1`, [cust.id]);
      await db.query(`delete from shopping_carts where customer_id = $1`, [cust.id]);
      // Orders are kept for the fiscal retention period (7 years) without the customer profile.
      await db.query(`update customers set user_id = null, name = 'Verwijderd account', phone = '', birth_date = null,
                        email = 'verwijderd+' || id || '@nachtdraken.invalid', marketing_consent = false, status = 'geblokkeerd' where id = $1`, [cust.id]);
      await logEvent(db, cust.id, 'klant', 'Account verwijderd op verzoek van klant');
    }
  });
  const { error } = await adminAuth().deleteUser(user.id);
  if (error) throw new Error(`auth delete failed: ${error.message}`);
  await audit(null, 'account.deleted', 'customer', null, {});
  return c.json({ ok: true });
});

// ── Marketing opt-out (no login needed; the token is personal and random) ──
async function unsubscribe(token: string) {
  const cu = await one<any>(`update customers set marketing_consent = false, marketing_consent_at = now(), marketing_consent_source = 'afmeldlink'
                              where unsubscribe_token = $1 returning id`, [token]);
  if (!cu) return false;
  await logEvent(pool, cu.id, 'toestemming', 'Afgemeld voor marketingmails via afmeldlink');
  return true;
}
app.post('/unsubscribe', async (c) => {
  await rateLimit(`unsub:${clientIp(c)}`, 30, 600);
  const b = await body(c, z.object({ token: z.string().min(10).max(100) }));
  if (!(await unsubscribe(b.token))) throw notFound('Deze afmeldlink is ongeldig.');
  return c.json({ ok: true });
});
app.post('/unsubscribe/one-click', async (c) => {
  const token = c.req.query('token') ?? '';
  if (token.length < 10 || token.length > 100) throw notFound('Deze afmeldlink is ongeldig.');
  await rateLimit(`unsub:${clientIp(c)}`, 30, 600);
  if (!(await unsubscribe(token))) throw notFound('Deze afmeldlink is ongeldig.');
  return c.json({ ok: true });
});

export default serve(app);
