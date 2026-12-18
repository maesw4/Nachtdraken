// End-to-end tests for the Supabase backend: real schema + RLS + seed in Postgres, the real Edge Function source,
// the real @supabase/supabase-js client, real PDOK address lookups. Supabase's own services (Auth, PostgREST,
// Storage, Functions runtime) are imitated by tests/harness/gateway.mts — see TESTING_REPORT.md for what that means.
// Run: npm run test:supabase   (needs the local Postgres from `npm run db:start`)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { resetDb, DB_URL } from './harness/reset-db.mjs';

let gw: typeof import('./harness/gateway.mts');
let server: import('node:http').Server;
let db: pg.Client;
const ORIGIN = 'http://localhost:5173';

// ───────── helpers ─────────
const client = () => createClient(gw.BASE, gw.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
interface Actor { sb: SupabaseClient; token?: string; cart?: string; userId?: string; email?: string }
async function call(a: Actor | null, method: string, fnPath: string, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { apikey: gw.ANON_KEY, origin: ORIGIN, ...headers };
  if (a?.token) h.authorization = `Bearer ${a.token}`;
  if (a?.cart) h['x-cart-token'] = a.cart;
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(`${gw.BASE}/functions/v1/${fnPath}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const issued = r.headers.get('x-cart-token');
  if (a && issued) a.cart = issued;
  const text = await r.text();
  let data: any; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}
async function signUpAndConfirm(email: string, password: string, name: string, marketing = false): Promise<Actor> {
  const sb = client();
  const { data, error } = await sb.auth.signUp({ email, password, options: { data: { name, phone: '0612345678', marketing } } });
  assert.equal(error, null);
  assert.equal(data.session, null, 'e-mail confirmation required → no session yet');
  const mail = (await (await fetch(`${gw.BASE}/__harness/mail`)).json()).filter((m: any) => m.to === email && m.type === 'signup').at(-1);
  assert.ok(mail, 'confirmation mail captured');
  const v = await sb.auth.verifyOtp({ token_hash: mail.tokenHash, type: 'signup' });
  assert.equal(v.error, null);
  return { sb, token: v.data.session!.access_token, userId: v.data.user!.id, email };
}
async function login(email: string, password: string): Promise<Actor> {
  const sb = client();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  assert.equal(error, null, error?.message);
  return { sb: authed(data.session!.access_token), token: data.session!.access_token, userId: data.user!.id, email };
}
/** supabase-js client that sends the user's access token (like the browser after login). */
const authed = (token: string) => createClient(gw.BASE, gw.ANON_KEY, { auth: { persistSession: false }, global: { headers: { authorization: `Bearer ${token}` } } });
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const balance = async (userId: string) => (await one(`select coalesce(l.balance,0) b from customers c left join loyalty_accounts l on l.customer_id = c.id where c.user_id = $1`, [userId]))?.b ?? 0;
const ledgerSum = async (userId: string) => Number((await one(`select coalesce(sum(t.points),0) s from loyalty_transactions t join customers c on c.id = t.customer_id where c.user_id = $1`, [userId])).s);

const products: any = {};
async function fillCart(a: Actor, lines: [string, number][]) {
  for (const [slug, qty] of lines) {
    const r = await call(a, 'POST', 'cart/items', { productId: products[slug].id, qty, mode: 'set' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
}
/** Enough of a product to pass the €10 minimum order of the nearest delivery zone. */
const qtyFor = (slug: string, minCents = 1200) => Math.min(20, Math.max(1, Math.ceil(minCents / products[slug].price_cents)));
const ADDRESS = { postcode: '1012 JS', houseNumber: '1', addition: '' };   // Dam 1, Amsterdam (≈ 1 km from the default shop origin)
const checkoutBody = (email: string, extra: object = {}) => ({ name: 'Test Klant', email, phone: '0612345678', ...ADDRESS, instructions: '', paymentMethod: 'ideal', acceptTerms: true, ...extra });
const payId = (checkoutUrl: string) => checkoutUrl.split('/testbetaling/')[1]!;
async function checkoutAndPay(a: Actor, email: string, outcome = 'paid', key = crypto.randomUUID()) {
  const r = await call(a, 'POST', 'create-order', checkoutBody(email), { 'x-idempotency-key': key });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const p = await call(null, 'POST', `test-payment/${payId(r.data.checkoutUrl)}`, { outcome });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  return r.data as { number: string; accessToken: string; checkoutUrl: string };
}

before(async () => {
  await resetDb({ seed: true, quiet: true });
  gw = await import('./harness/gateway.mts');
  server = await gw.startGateway();
  db = new pg.Client(DB_URL);
  await db.connect();
  // Tests may run at any time of day: open 24/7 for the test database only.
  await db.query(`update business_settings set value = jsonb_set(value, '{days}', (select jsonb_agg(jsonb_build_object('day', d, 'open', '00:00', 'close', '23:59', 'closed', false)) from generate_series(0,6) d)) || '{"lastOrderMinutesBeforeClose":0}' where key = 'hours'`);
  for (const r of (await db.query(`select id, slug, price_cents, points, stock from products where deleted_at is null`)).rows) products[r.slug] = r;
});
after(async () => {
  await db?.end();
  server?.close();
  await gw?.closePool();
  const { closeDb } = await import('../supabase/functions/_shared/db.ts');
  await closeDb();
});

// ═════════════ 1. Public catalogue (anon) ═════════════
test('anon: public RPCs return the catalogue', async () => {
  const sb = client();
  const cfg = await sb.rpc('get_public_config');
  assert.equal(cfg.error, null);
  assert.equal(cfg.data.store.name, 'Nachtdraken');
  assert.ok(cfg.data.categories.length >= 10);
  assert.equal(cfg.data.loyalty.awardOn, 'paid');
  const list = await sb.rpc('list_products', { p_limit: 200 });
  assert.equal(list.error, null);
  assert.ok(list.data.products.length >= 60, `products: ${list.data.products.length}`);
  const prod = await sb.rpc('get_product', { p_slug: list.data.products[0].slug });
  assert.equal(prod.data.product.slug, list.data.products[0].slug);
  const sug = await sb.rpc('search_suggest', { p_q: 'cola' });
  assert.ok(sug.data.products.length > 0);
  const home = await sb.rpc('get_home');
  assert.equal(home.error, null);
  assert.ok(Array.isArray(home.data.banners));
  const me = await sb.rpc('get_me');
  assert.equal(me.data, null);
});

test('anon: private tables and privileged functions are not reachable', async () => {
  for (const t of ['customers', 'orders', 'payments', 'email_logs', 'loyalty_transactions', 'admin_users', 'audit_logs', 'business_settings', 'support_tickets', 'order_notes', 'discount_codes']) {
    const r = await gw.asUser(null, `select * from public.${t} limit 1`);
    assert.ok(r.error, `anon must not read ${t}`);
  }
  const sb = client();
  for (const fn of ['apply_points', 'award_order_points', 'my_points']) {
    const r = await sb.rpc(fn, {});
    assert.ok(r.error, `anon must not execute ${fn}`);
  }
  // Inactive products / categories are hidden even from direct table reads.
  await db.query(`update products set available = false where slug = $1`, [Object.keys(products)[0]]);
  const hiddenCat = await one(`select id from product_categories order by sort desc limit 1`);
  await db.query(`update product_categories set active = false where id = $1`, [hiddenCat.id]);
  const visible = await gw.asUser(null, `select count(*)::int n from public.products where category_id = $1`, [hiddenCat.id]);
  assert.equal(visible.rows![0].n, 0, 'products of an inactive category are not visible');
  await db.query(`update product_categories set active = true where id = $1`, [hiddenCat.id]);
  await db.query(`update products set available = true where slug = $1`, [Object.keys(products)[0]]);
});

// ═════════════ 2. Accounts + RLS between customers ═════════════
let A: Actor, B: Actor;
test('auth: sign-up needs e-mail confirmation; trigger creates profile, customer, loyalty account and welcome points', async () => {
  const sb = client();
  await sb.auth.signUp({ email: 'anna@example.com', password: 'geheim-wachtwoord-1', options: { data: { name: 'Anna de Vries', marketing: true } } });
  const early = await sb.auth.signInWithPassword({ email: 'anna@example.com', password: 'geheim-wachtwoord-1' });
  assert.match(early.error?.message ?? '', /not confirmed/i);
  const mail = (await (await fetch(`${gw.BASE}/__harness/mail`)).json()).find((m: any) => m.to === 'anna@example.com');
  const v = await sb.auth.verifyOtp({ token_hash: mail.tokenHash, type: 'signup' });
  assert.equal(v.error, null);
  A = { sb: authed(v.data.session!.access_token), token: v.data.session!.access_token, userId: v.data.user!.id, email: 'anna@example.com' };
  const me = await A.sb.rpc('get_me');
  assert.equal(me.data.name, 'Anna de Vries');
  assert.equal(me.data.role, 'customer');
  assert.equal(me.data.pointsBalance, 25, 'welcome points');
  assert.equal(me.data.marketingConsent, true);
  B = await signUpAndConfirm('bram@example.com', 'ander-wachtwoord-2', 'Bram Jansen');
  B.sb = authed(B.token!);
  const welcome = await one(`select count(*)::int n from email_logs where to_email = 'anna@example.com' and template_key = 'welcome'`);
  assert.equal(welcome.n, 1, 'welcome e-mail queued once');
});

test('auth: a role in user metadata does not make anyone staff', async () => {
  const sb = client();
  await sb.auth.signUp({ email: 'sneaky@example.com', password: 'wachtwoord-123', options: { data: { name: 'Sneaky', role: 'admin', staff: true } } });
  const mail = (await (await fetch(`${gw.BASE}/__harness/mail`)).json()).find((m: any) => m.to === 'sneaky@example.com');
  const v = await sb.auth.verifyOtp({ token_hash: mail.tokenHash, type: 'signup' });
  const s: Actor = { sb: authed(v.data.session!.access_token), token: v.data.session!.access_token };
  assert.equal((await s.sb.rpc('get_me')).data.role, 'customer');
  assert.equal((await call(s, 'GET', 'admin-management/dashboard')).status, 403);
  assert.equal((await call(s, 'GET', 'admin-management/staff')).status, 403);
});

test('RLS: customers only see their own data', async () => {
  await call(A, 'POST', 'account/addresses', { label: 'Thuis', ...ADDRESS, instructions: 'Bel 2x' });
  await call(B, 'POST', 'account/addresses', { label: 'Werk', postcode: '1017 CT', houseNumber: '1', addition: '' });
  const aAddr = await A.sb.rpc('my_addresses');
  assert.equal(aAddr.data.length, 1);
  assert.equal(aAddr.data[0].label, 'Thuis');
  for (const t of ['customers', 'addresses', 'loyalty_accounts', 'loyalty_transactions', 'profiles']) {
    const r = await gw.asUser(A.userId!, `select * from public.${t}`);
    assert.equal(r.error, undefined, `${t}: ${r.error}`);
    const foreign = r.rows!.filter((row: any) => JSON.stringify(row).includes('bram@example.com') || row.label === 'Werk' || (row.user_id && row.user_id !== A.userId) || (t === 'profiles' && row.id !== A.userId));
    assert.equal(foreign.length, 0, `A sees B's ${t}`);
    assert.ok(r.rows!.length >= 1, `A sees own ${t}`);
  }
  for (const t of ['email_logs', 'payments', 'order_notes', 'customer_notes', 'audit_logs', 'admin_users', 'discount_codes', 'business_settings']) {
    const r = await gw.asUser(A.userId!, `select * from public.${t}`);
    assert.ok(r.error || r.rows!.length === 0, `customer must not read ${t}`);
  }
  // Writes from the browser are impossible (all writes go through Edge Functions).
  const w = await gw.asUser(A.userId!, `update public.loyalty_accounts set balance = 99999`);
  assert.ok(w.error, 'direct balance update must fail');
  const w2 = await gw.asUser(A.userId!, `insert into public.admin_users (user_id, role) values ($1, 'admin')`, [A.userId]);
  assert.ok(w2.error, 'self-promotion must fail');
});

// ═════════════ 3. Cart, checkout, payment, loyalty ═════════════
let guestOrder: { number: string; accessToken: string };
test('guest: cart → delivery check → checkout → test payment → order page', async () => {
  const g: Actor = { sb: client() };
  const slugs = Object.keys(products).filter((s) => products[s].stock == null || products[s].stock > 5);
  await fillCart(g, [[slugs[0]!, 2], [slugs[1]!, 1], [slugs[2]!, 3]]);
  assert.ok(g.cart, 'cart token issued');
  const cart = await call(g, 'GET', 'cart');
  assert.equal(cart.data.totals.lines.length, 3);
  const dc = await call(g, 'POST', 'validate-delivery-area', ADDRESS);
  assert.equal(dc.status, 200, JSON.stringify(dc.data));
  assert.equal(dc.data.found, true);
  assert.equal(dc.data.deliverable, true, JSON.stringify(dc.data));
  const far = await call(g, 'POST', 'validate-delivery-area', { postcode: '9712 HN', houseNumber: '1' });   // Grote Markt, Groningen
  assert.equal(far.data.found, true, JSON.stringify(far.data));
  assert.equal(far.data.deliverable, false);
  const preview = await call(g, 'POST', 'cart/preview', ADDRESS);
  assert.equal(preview.status, 200);
  assert.ok(preview.data.totals.totalCents > 0);

  const key = crypto.randomUUID();
  const r1 = await call(g, 'POST', 'create-order', checkoutBody('gast@example.com'), { 'x-idempotency-key': key });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  assert.match(r1.data.checkoutUrl, /\/testbetaling\//);
  const r2 = await call(g, 'POST', 'create-order', checkoutBody('gast@example.com'), { 'x-idempotency-key': key });
  assert.equal(r2.data.number, r1.data.number, 'same idempotency key → same order');
  assert.equal((await one(`select count(*)::int n from orders where contact_email = 'gast@example.com'`)).n, 1, 'no duplicate order');

  const before = await call(null, 'GET', `get-order/${r1.data.number}`);
  assert.equal(before.status, 404, 'no access without token/e-mail');
  const pay = await call(null, 'POST', `test-payment/${payId(r1.data.checkoutUrl)}`, { outcome: 'paid' });
  assert.equal(pay.status, 200);
  const again = await call(null, 'POST', `test-payment/${payId(r1.data.checkoutUrl)}`, { outcome: 'paid' });
  assert.equal(again.status, 409, 'payment cannot be confirmed twice');
  const o = await call(null, 'GET', `get-order/${r1.data.number}?t=${r1.data.accessToken}`);
  assert.equal(o.status, 200);
  assert.equal(o.data.status, 'new');
  assert.equal(o.data.paymentStatus, 'paid');
  assert.equal(o.data.isGuest, true);
  assert.equal(o.data.liveTracking, false);
  const byMail = await call(null, 'GET', `get-order/${r1.data.number}?email=GAST@example.com`);
  assert.equal(byMail.status, 200, 'guest can look up with the order e-mail');
  const wrongMail = await call(null, 'GET', `get-order/${r1.data.number}?email=iemand@example.com`);
  assert.equal(wrongMail.status, 404);
  const mails = (await db.query(`select template_key, status from email_logs where order_id = (select id from orders where number = $1)`, [r1.data.number])).rows;
  assert.ok(mails.some((m) => m.template_key === 'order_confirmation' && ['sent', 'logged', 'queued'].includes(m.status)), JSON.stringify(mails));
  const cartAfter = await call(g, 'GET', 'cart');
  assert.equal(cartAfter.data.totals.lines.length, 0, 'cart emptied after payment');
  guestOrder = r1.data;
  const pts = await one(`select count(*)::int n from loyalty_transactions t join orders o on o.id = t.order_id where o.number = $1`, [r1.data.number]);
  assert.equal(pts.n, 0, 'guests earn no points');
});

test('loyalty: points only after confirmed payment, exactly once', async () => {
  const start = await balance(A.userId!);
  A.cart = undefined;
  const slug = Object.keys(products).find((s) => products[s].points > 0 && (products[s].stock == null || products[s].stock > 5))!;
  const qty = qtyFor(slug);
  await fillCart(A, [[slug, qty]]);
  const r = await call(A, 'POST', 'create-order', checkoutBody(A.email!), { 'x-idempotency-key': crypto.randomUUID() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const order = await one(`select id, points_to_earn from orders where number = $1`, [r.data.number]);
  assert.equal(order.points_to_earn, products[slug].points * qty);
  assert.equal(await balance(A.userId!), start, 'nothing credited before payment');
  await call(null, 'POST', `test-payment/${payId(r.data.checkoutUrl)}`, { outcome: 'paid' });
  assert.equal(await balance(A.userId!), start + order.points_to_earn, 'credited on payment');
  // Awarding again (manual fallback, delivered status) never doubles it.
  const admin = await adminActor();
  const aw = await call(admin, 'POST', 'calculate-loyalty-points/award', { order: r.data.number });
  assert.equal(aw.data.awarded, 0);
  assert.equal(await balance(A.userId!), start + order.points_to_earn);
  assert.equal(await balance(A.userId!), await ledgerSum(A.userId!), 'balance equals ledger');
  const mine = await A.sb.rpc('my_points');
  assert.equal(mine.data.balance, start + order.points_to_earn);
});

test('loyalty: failed payment earns nothing and releases stock', async () => {
  const start = await balance(A.userId!);
  const slug = Object.keys(products).find((s) => products[s].points > 0)!;
  await db.query(`update products set stock = 20 where slug = $1`, [slug]);   // stock tracking on for this product
  const stock0 = 20;
  const qty = qtyFor(slug);
  await fillCart(A, [[slug, qty]]);
  const r = await call(A, 'POST', 'create-order', checkoutBody(A.email!), { 'x-idempotency-key': crypto.randomUUID() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await one(`select stock from products where slug = $1`, [slug])).stock, stock0 - qty, 'stock reserved');
  await call(null, 'POST', `test-payment/${payId(r.data.checkoutUrl)}`, { outcome: 'failed' });
  assert.equal((await one(`select stock from products where slug = $1`, [slug])).stock, stock0, 'stock released');
  assert.equal(await balance(A.userId!), start);
  const o = await call(A, 'GET', `get-order/${r.data.number}`);
  assert.equal(o.data.status, 'payment_failed');
  const moves = await one(`select count(*)::int n from inventory_movements m join products p on p.id = m.product_id where p.slug = $1`, [slug]);
  assert.ok(moves.n >= 2, 'inventory movements recorded');
  await call(A, 'DELETE', 'cart');
});

test('loyalty: redeem — balance check, one voucher, concurrency, cancel returns points', async () => {
  const admin = await adminActor();
  const rewards = (await A.sb.rpc('my_points')).data.rewards;
  const cheapest = rewards[0];
  const bal = await balance(A.userId!);
  if (bal >= cheapest.points_cost) {
    await call(admin, 'POST', `admin-management/customers/${(await one(`select id from customers where user_id = $1`, [A.userId])).id}/points`,
      { points: -(bal - cheapest.points_cost + 1), description: 'Test: saldo net onder beloning' }, { 'x-idempotency-key': crypto.randomUUID() });
  }
  const low = await call(A, 'POST', 'redeem-loyalty-points', { rewardId: cheapest.id });
  assert.equal(low.status, 409);
  assert.equal(low.data.code, 'insufficient_points');

  const custId = (await one(`select id from customers where user_id = $1`, [A.userId])).id;
  const key = crypto.randomUUID();
  const adj1 = await call(admin, 'POST', `admin-management/customers/${custId}/points`, { points: cheapest.points_cost, description: 'Test: bijboeking' }, { 'x-idempotency-key': key });
  const adj2 = await call(admin, 'POST', `admin-management/customers/${custId}/points`, { points: cheapest.points_cost, description: 'Test: bijboeking' }, { 'x-idempotency-key': key });
  assert.equal(adj1.data.duplicate, false);
  assert.equal(adj2.data.duplicate, true, 'same idempotency key → booked once');
  const enough = await balance(A.userId!);
  assert.ok(enough >= cheapest.points_cost && enough < 2 * cheapest.points_cost);

  // Two redemptions at the same time: exactly one wins.
  const [x, y] = await Promise.all([call(A, 'POST', 'redeem-loyalty-points', { rewardId: cheapest.id }), call(A, 'POST', 'redeem-loyalty-points', { rewardId: cheapest.id })]);
  assert.deepEqual([x.status, y.status].sort(), [201, 409], `${x.status}/${y.status} ${JSON.stringify([x.data, y.data])}`);
  const won = x.status === 201 ? x.data : y.data;
  assert.equal(await balance(A.userId!), enough - cheapest.points_cost);
  assert.ok(await balance(A.userId!) >= 0);
  const c1 = await call(A, 'POST', 'redeem-loyalty-points/cancel', { redemptionId: won.redemption.id });
  assert.equal(c1.status, 200);
  assert.equal(await balance(A.userId!), enough, 'points returned');
  const c2 = await call(A, 'POST', 'redeem-loyalty-points/cancel', { redemptionId: won.redemption.id });
  assert.equal(c2.status, 409, 'cannot cancel twice');
  assert.equal(await balance(A.userId!), enough);
  // B cannot cancel A's voucher.
  const again = await call(A, 'POST', 'redeem-loyalty-points', { rewardId: cheapest.id });
  const steal = await call(B, 'POST', 'redeem-loyalty-points/cancel', { redemptionId: again.data.redemption.id });
  assert.equal(steal.status, 404);
  await call(A, 'POST', 'redeem-loyalty-points/cancel', { redemptionId: again.data.redemption.id });
  assert.equal(await balance(A.userId!), await ledgerSum(A.userId!), 'balance equals ledger');
});

test('loyalty: voucher used at checkout; cancellation refunds and reverses earned + redeemed points', async () => {
  const rewards = (await A.sb.rpc('my_points')).data.rewards;
  const reward = rewards[0];
  const start = await balance(A.userId!);
  assert.ok(start >= reward.points_cost);
  const slug = Object.keys(products).find((s) => products[s].points > 0 && products[s].price_cents >= 300 && (products[s].stock == null || products[s].stock > 10))!;
  await fillCart(A, [[slug, 6]]);
  const put = await call(A, 'PUT', 'cart/reward', { rewardId: reward.id });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.totals.rewardDiscountCents, reward.discount_cents);
  assert.equal(await balance(A.userId!), start - reward.points_cost, 'points deducted when voucher is created');
  const o = await checkoutAndPay(A, A.email!);
  const ord = await one(`select id, points_to_earn, points_redeemed, total_cents from orders where number = $1`, [o.number]);
  assert.equal(ord.points_redeemed, reward.points_cost);
  assert.equal(await balance(A.userId!), start - reward.points_cost + ord.points_to_earn);
  assert.equal((await one(`select status from loyalty_redemptions where order_id = $1`, [ord.id])).status, 'used');

  const admin = await adminActor();
  const cust = await call(A, 'POST', `manage-order-status/${o.number}/cancel`, { reason: 'Test' });
  assert.equal(cust.status, 403, 'customers cannot cancel via staff function');
  const cancel = await call(admin, 'POST', `manage-order-status/${o.number}/cancel`, { reason: 'Klant belde af' });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.data));
  assert.equal(cancel.data.refunded, ord.total_cents);
  assert.equal(await balance(A.userId!), start, 'earned points taken back, redeemed points returned');
  const twice = await call(admin, 'POST', `manage-order-status/${o.number}/cancel`, { reason: 'Nog eens' });
  assert.equal(twice.status, 409);
  assert.equal(await balance(A.userId!), start);
  assert.equal(await balance(A.userId!), await ledgerSum(A.userId!));
  const dup = await one(`select count(*)::int n from (select idempotency_key from loyalty_transactions group by idempotency_key having count(*) > 1) d`);
  assert.equal(dup.n, 0, 'no duplicate ledger keys');
});

// ═════════════ 4. Staff / admin ═════════════
let adminCache: Actor | null = null;
async function adminActor(): Promise<Actor> {
  if (adminCache) return adminCache;
  // First admin, exactly as SUPABASE_SETUP.md describes: create the user in Supabase Auth, then one SQL insert.
  const r = await fetch(`${gw.BASE}/auth/v1/admin/users`, { method: 'POST', headers: { authorization: `Bearer ${gw.SERVICE_KEY}`, apikey: gw.SERVICE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'eigenaar@example.com', password: 'beheer-wachtwoord-9', email_confirm: true, app_metadata: { staff: true }, user_metadata: { name: 'Eigenaar' } }) });
  const u = await r.json();
  await db.query(`insert into admin_users (user_id, role) values ($1, 'admin')`, [u.id]);
  adminCache = await login('eigenaar@example.com', 'beheer-wachtwoord-9');
  return adminCache;
}

test('staff: order status flow, ID check, notes, e-mails', async () => {
  const admin = await adminActor();
  assert.equal((await admin.sb.rpc('get_me')).data.role, 'admin');
  const staffRes = await call(admin, 'POST', 'admin-management/staff', { name: 'Medewerker', email: 'staff@example.com', password: 'staff-wachtwoord-1', role: 'staff' });
  assert.equal(staffRes.status, 201, JSON.stringify(staffRes.data));
  const staff = await login('staff@example.com', 'staff-wachtwoord-1');
  assert.equal((await one(`select count(*)::int n from customers where user_id = $1`, [staff.userId])).n, 0, 'staff accounts are not shop customers');
  const o = guestOrder.number;
  assert.equal((await call(B, 'POST', `manage-order-status/${o}/status`, { status: 'preparing' })).status, 403);
  for (const s of ['preparing', 'ready', 'out_for_delivery', 'delivered']) {
    const r = await call(staff, 'POST', `manage-order-status/${o}/status`, { status: s });
    assert.equal(r.status, 200, `${s}: ${JSON.stringify(r.data)}`);
  }
  const back = await call(staff, 'POST', `manage-order-status/${o}/status`, { status: 'preparing' });
  assert.equal(back.status, 409, 'no going back');
  const note = await call(staff, 'POST', `manage-order-status/${o}/notes`, { body: 'Klant was erg vriendelijk' });
  assert.equal(note.status, 201);
  const view = await call(null, 'GET', `get-order/${o}?t=${guestOrder.accessToken}`);
  assert.equal(view.data.status, 'delivered');
  assert.equal(view.data.history.length, 5 + 1);
  assert.ok(!JSON.stringify(view.data).includes('vriendelijk'), 'internal notes never reach the customer');
  const mails = (await db.query(`select template_key from email_logs where order_id = (select id from orders where number = $1)`, [o])).rows.map((r) => r.template_key);
  assert.ok(mails.includes('delivery_confirmation'), mails.join(','));
  // Every step has its own e-mail, each exactly once.
  for (const k of ['order_preparing', 'order_out_for_delivery']) assert.equal(mails.filter((x) => x === k).length, 1, `${k}: ${mails.join(',')}`);
  // Staff are not admins.
  assert.equal((await call(staff, 'POST', `refund-order/${o}`, { amountCents: 100, reason: 'Test' })).status, 403);
  assert.equal((await call(staff, 'PUT', 'admin-management/settings/loyalty', { enabled: true, welcomePoints: 1, rewardReminderEnabled: true, awardOn: 'paid' })).status, 403);
  assert.equal((await call(staff, 'GET', 'admin-management/staff')).status, 403);
});

test('admin: partial refund with idempotency; points reversed pro rata', async () => {
  const admin = await adminActor();
  // Deterministic choice (the products map has no fixed order) and enough to pass the minimum order amount.
  const slug = Object.keys(products).sort().find((s) => products[s].points > 0 && (products[s].stock == null || products[s].stock > 20))!;
  await fillCart(B, [[slug, Math.max(4, qtyFor(slug))]]);
  const start = await balance(B.userId!);
  const o = await checkoutAndPay(B, B.email!);
  const ord = await one(`select id, total_cents, points_to_earn from orders where number = $1`, [o.number]);
  assert.equal(await balance(B.userId!), start + ord.points_to_earn);
  const half = Math.floor(ord.total_cents / 2);
  const key = crypto.randomUUID();
  const r1 = await call(admin, 'POST', `refund-order/${o.number}`, { amountCents: half, reason: 'Product beschadigd' }, { 'x-idempotency-key': key });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  const r2 = await call(admin, 'POST', `refund-order/${o.number}`, { amountCents: half, reason: 'Product beschadigd' }, { 'x-idempotency-key': key });
  assert.equal(r2.data.duplicate, true);
  assert.equal((await one(`select refunded_cents from payments where order_id = $1`, [ord.id])).refunded_cents, half, 'refunded once');
  assert.equal(await balance(B.userId!), start + ord.points_to_earn - r1.data.pointsReversed);
  const tooMuch = await call(admin, 'POST', `refund-order/${o.number}`, { amountCents: ord.total_cents, reason: 'Te veel' });
  assert.equal(tooMuch.status, 400);
  const rest = await call(admin, 'POST', `refund-order/${o.number}`, { amountCents: ord.total_cents - half, reason: 'Rest' });
  assert.equal(rest.status, 200);
  assert.equal(await balance(B.userId!), start, 'full refund → all earned points reversed');
  assert.equal((await one(`select payment_status from orders where id = $1`, [ord.id])).payment_status, 'refunded');
});

test('admin: dashboard, catalogue CRUD, settings, audit log', async () => {
  const admin = await adminActor();
  const d = await call(admin, 'GET', 'admin-management/dashboard?days=30');
  assert.equal(d.status, 200);
  assert.ok(d.data.orders >= 1);
  assert.deepEqual(d.data.integrations, { payments: 'test', email: gw.MAIL_MODE });
  const cats = await call(admin, 'GET', 'admin-management/categories');
  const p = await call(admin, 'POST', 'admin-management/products', {
    name: 'Testproduct Nachtsnack', description: 'Test', categoryId: cats.data.categories[0].id, priceCents: 249, promoPriceCents: 199,
    depositCents: 0, unitLabel: '100 g', points: 5, imageUrl: null, stock: 10, available: true,
  });
  assert.equal(p.status, 201, JSON.stringify(p.data));
  assert.equal((await client().rpc('get_product', { p_slug: p.data.slug })).data.product.effectivePriceCents, 199, 'visible in shop immediately');
  const bad = await call(admin, 'POST', 'admin-management/products', { name: 'X', categoryId: null, priceCents: 100, promoPriceCents: 150 });
  assert.equal(bad.status, 400);
  const patch = await call(admin, 'PATCH', `admin-management/products/${p.data.id}`, { stock: 3 });
  assert.equal(patch.status, 200);
  assert.equal((await one(`select count(*)::int n from inventory_movements where product_id = $1 and reason = 'voorraadtelling'`, [p.data.id])).n, 1);
  assert.equal((await one(`select count(*)::int n from price_history where product_id = $1`, [p.data.id])).n, 1);
  const code = await call(admin, 'POST', 'admin-management/discount-codes', { code: 'nacht5', kind: 'fixed', value: 500, minOrderCents: 1500 });
  assert.equal(code.status, 201);
  assert.equal(code.data.code, 'NACHT5');
  const dupCode = await call(admin, 'POST', 'admin-management/discount-codes', { code: 'NACHT5', kind: 'fixed', value: 500 });
  assert.equal(dupCode.status, 409);
  const set = await call(admin, 'PUT', 'admin-management/settings/loyalty', { enabled: true, welcomePoints: 30, rewardReminderEnabled: true, awardOn: 'delivered' });
  assert.equal(set.status, 200);
  assert.equal((await client().rpc('get_public_config')).data.loyalty.awardOn, 'delivered');
  await call(admin, 'PUT', 'admin-management/settings/loyalty', { enabled: true, welcomePoints: 25, rewardReminderEnabled: true, awardOn: 'paid' });
  const audit = await call(admin, 'GET', 'admin-management/audit');
  assert.ok(audit.data.entries.some((e: any) => e.action === 'order.refund'));
  const del = await call(admin, 'DELETE', `admin-management/products/${p.data.id}`);
  assert.equal(del.status, 200);
  assert.equal((await client().rpc('get_product', { p_slug: p.data.slug })).data, null, 'deleted product disappears from the shop');
  const self = await call(admin, 'PATCH', `admin-management/staff/${admin.userId}`, { role: 'staff' });
  assert.equal(self.status, 400, 'cannot demote yourself');
});

// ═════════════ 5. Storage ═════════════
test('homepage: banners, sections and collections come from the database and are managed in the admin', async () => {
  const home = (await client().rpc('get_home')).data;
  assert.ok(home.banners.some((b: any) => b.products.length >= 3 && b.cta_href.startsWith('/')), 'campaign banners carry product photos');
  assert.ok(home.sections.some((s: any) => s.kind === 'popular' && s.products.length > 0));
  assert.ok(home.sections.some((s: any) => s.kind === 'occasions'));
  assert.ok(home.sections.every((s: any) => s.kind === 'occasions' || s.products.length > 0), 'empty rails are left out');
  assert.ok(home.sections.flatMap((s: any) => s.products).every((p: any) => p.available), 'rails only show products that can be ordered');
  assert.equal(home.sections.find((s: any) => s.kind === 'again'), undefined, 'guests get no "ordered again" rail');
  const film = (await client().rpc('get_collection', { p_slug: 'filmavond' })).data;
  assert.equal(film.slug, 'filmavond');
  assert.ok(film.products.length >= 5 && film.images.length === 4);
  assert.equal((await client().rpc('get_collection', { p_slug: 'bestaat-niet' })).data, null);
  // Visitors cannot write the new tables, and see only active rows.
  const w = await client().from('collections').insert({ slug: 'hack', title: 'x' });
  assert.ok(w.error, 'anon insert refused');
  const merch = await client().rpc('merch_products', { p_kind: 'deals', p_slugs: [], p_ids: [], p_max: 5 });
  assert.ok(merch.error, 'internal helper is not callable');

  const admin = await adminActor();
  const prods = (await call(admin, 'GET', 'admin-management/products')).data.products;
  const ids = prods.filter((p: any) => !p.isBundle && p.available).slice(0, 3).map((p: any) => p.id);
  const k = await call(admin, 'POST', 'admin-management/collections', { slug: 'testavond', title: 'Testavond', subtitle: 'Alles voor de test', color: '#C9D8FF', productIds: ids });
  assert.equal(k.status, 201, JSON.stringify(k.data));
  assert.deepEqual(k.data.product_ids, ids, 'product order is kept');
  assert.equal((await call(admin, 'POST', 'admin-management/collections', { slug: 'testavond', title: 'Dubbel' })).status, 409);
  assert.equal((await call(admin, 'POST', 'admin-management/collections', { slug: 'Geen Slug!', title: 'Fout' })).status, 400);
  const sec = await call(admin, 'POST', 'admin-management/home-sections', { title: 'Testrij', kind: 'collection', collectionId: k.data.id, sort: -1 });
  assert.equal(sec.status, 201, JSON.stringify(sec.data));
  assert.equal((await call(admin, 'POST', 'admin-management/home-sections', { title: 'Leeg', kind: 'categories', categorySlugs: [] })).status, 400);
  const first = (await client().rpc('get_home')).data.sections[0];
  assert.equal(first.title, 'Testrij', 'new section shows up immediately, in the chosen position');
  assert.equal(first.link, '/collectie/testavond');
  assert.deepEqual(first.products.map((p: any) => p.id), ids);
  const banner = (await call(admin, 'GET', 'admin-management/banners')).data.items[0];
  const upd = await call(admin, 'PUT', `admin-management/banners/${banner.id}`, { title: 'Nieuwe kop', ctaHref: '/collectie/testavond', theme: 'bes', productIds: ids, active: true, sort: banner.sort });
  assert.equal(upd.status, 200, JSON.stringify(upd.data));
  assert.ok((await client().rpc('get_home')).data.banners.some((b: any) => b.title === 'Nieuwe kop' && b.theme === 'bes' && b.products.length === 3));
  await call(admin, 'PUT', `admin-management/collections/${k.data.id}`, { slug: 'testavond', title: 'Testavond', productIds: ids, active: false });
  assert.equal((await client().rpc('get_collection', { p_slug: 'testavond' })).data, null, 'inactive collection is hidden');
  assert.equal((await client().rpc('get_home')).data.sections[0].title === 'Testrij', false, 'its section disappears too');
  assert.equal((await call(admin, 'DELETE', `admin-management/home-sections/${sec.data.id}`)).status, 200);
  assert.equal((await call(admin, 'DELETE', `admin-management/collections/${k.data.id}`)).status, 200);
});

test('storage: staff upload → public URL → product image; customers and wrong types are refused', async () => {
  const admin = await adminActor();
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005fe02fea7d6a5e90000000049454e44ae426082', 'hex');
  const up = (a: Actor, bucket: string, name: string, type = 'image/png', bodyBuf: Buffer = png) =>
    fetch(`${gw.BASE}/storage/v1/object/${bucket}/${name}`, { method: 'POST', headers: { authorization: `Bearer ${a.token}`, apikey: gw.ANON_KEY, 'content-type': type }, body: bodyBuf });
  const ok = await up(admin, 'product-images', '2026/test.png');
  assert.equal(ok.status, 200, await ok.clone().text());
  const denied = await up(A, 'product-images', '2026/hack.png');
  assert.equal(denied.status, 400);
  assert.match(await denied.text(), /row-level security/);
  const html = await up(admin, 'product-images', '2026/x.html', 'text/html', Buffer.from('<script>alert(1)</script>'));
  assert.equal(html.status, 400, 'MIME type not allowed');
  const big = await up(admin, 'product-images', '2026/big.png', 'image/png', Buffer.alloc(6 * 1024 * 1024));
  assert.equal(big.status, 400, 'size limit');
  const url = `${gw.BASE}/storage/v1/object/public/product-images/2026/test.png`;
  assert.equal((await fetch(url)).status, 200, 'public read');
  // supabase-js upload from the browser code path (admin uploads directly to Storage)
  const { error } = await admin.sb.storage.from('category-images').upload('2026/cat.png', png, { contentType: 'image/png' });
  assert.equal(error, null);
  // A Blob/File (what the admin image uploader passes) is sent as multipart/form-data; the part's type is checked.
  const blobUp = await admin.sb.storage.from('product-images').upload('2026/blob.webp', new Blob([png], { type: 'image/webp' }));
  assert.equal(blobUp.error, null);
  const badBlob = await admin.sb.storage.from('product-images').upload('2026/blob.html', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }));
  assert.ok(badBlob.error, 'HTML inside multipart is refused too');
  const prodSlug = Object.keys(products)[3]!;
  const full = await call(admin, 'GET', `admin-management/products/${products[prodSlug].id}`);
  const pr = full.data.product;
  const save = await call(admin, 'PUT', `admin-management/products/${pr.id}`, {
    name: pr.name, description: pr.description, categoryId: pr.category_id, priceCents: pr.price_cents, promoPriceCents: pr.promo_price_cents,
    depositCents: pr.deposit_cents, unitLabel: pr.unit_label, unitPriceLabel: pr.unit_price_label, points: pr.points, imageUrl: url,
    imageCredit: '', imageSourceUrl: '', imageLicense: '', stock: pr.stock, available: pr.available, ageRestricted: pr.age_restricted, isBundle: pr.is_bundle,
    featured: pr.featured, isNew: pr.is_new, tags: pr.tags, sort: pr.sort, bundleItems: [],
  });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  assert.equal((await client().rpc('get_product', { p_slug: prodSlug })).data.product.imageUrl, url, 'shop shows the new image right away');
  const img = await one(`select storage_bucket, storage_path from product_images where product_id = $1 and is_primary`, [pr.id]);
  assert.deepEqual(img, { storage_bucket: 'product-images', storage_path: '2026/test.png' });
  const foreign = await call(admin, 'PUT', `admin-management/products/${pr.id}`, { ...save.data, name: pr.name, categoryId: pr.category_id, priceCents: pr.price_cents, imageUrl: 'https://evil.example/x.png' });
  assert.equal(foreign.status, 400, 'only own Storage URLs or site paths');
});

// ═════════════ 6. Support, consent, GDPR, jobs, misc ═════════════
test('support: ticket from guest, staff reply, e-mails', async () => {
  const r = await call(null, 'POST', 'create-support-ticket', { name: 'Gast Vraag', email: 'gast@example.com', orderNumber: guestOrder.number, category: 'bestelling', subject: 'Waar blijft mijn bestelling?', message: 'Hoi, ik wacht al een tijdje op mijn bestelling.' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(r.data.ticketNumber >= 501);
  const t = await one(`select id, order_id from support_tickets where number = $1`, [r.data.ticketNumber]);
  assert.ok(t.order_id, 'linked to the order because the e-mail matches');
  const r2 = await call(null, 'POST', 'create-support-ticket', { name: 'Iemand', email: 'ander@example.com', orderNumber: guestOrder.number, category: 'bestelling', subject: 'Andermans order', message: 'Probeer een ander zijn order te koppelen.' });
  assert.equal((await one(`select order_id from support_tickets where number = $1`, [r2.data.ticketNumber])).order_id, null, 'not linked with a different e-mail');
  const invalid = await call(null, 'POST', 'create-support-ticket', { name: 'X', email: 'geen-mail', subject: 'a', message: 'kort' });
  assert.equal(invalid.status, 400);
  const admin = await adminActor();
  const reply = await call(admin, 'POST', `admin-management/support/${t.id}/reply`, { body: 'Hij is onderweg!', close: true });
  assert.equal(reply.status, 200);
  const keys = (await db.query(`select template_key from email_logs where to_email = 'gast@example.com'`)).rows.map((x) => x.template_key);
  assert.ok(keys.includes('support_received') && keys.includes('support_reply'), keys.join(','));
});

test('marketing: consent is required, unsubscribe works without login, campaign respects it', async () => {
  const admin = await adminActor();
  const dry = await call(admin, 'POST', 'send-marketing-email', { segment: 'alle', subject: 'Nachtactie', message: 'Vanavond 10% korting op alles!', dryRun: true });
  assert.equal(dry.status, 200);
  const consenting = (await one(`select count(*)::int n from customers where marketing_consent and status = 'actief' and merged_into is null`)).n;
  assert.equal(dry.data.recipients, consenting);
  const tok = (await one(`select unsubscribe_token from customers where user_id = $1`, [A.userId])).unsubscribe_token;
  const un = await call(null, 'POST', `account/unsubscribe/one-click?token=${tok}`, {});
  assert.equal(un.status, 200);
  assert.equal((await one(`select marketing_consent from customers where user_id = $1`, [A.userId])).marketing_consent, false);
  const bad = await call(null, 'POST', 'account/unsubscribe', { token: 'x'.repeat(30) });
  assert.equal(bad.status, 404);
  const send = await call(admin, 'POST', 'send-marketing-email', { segment: 'alle', subject: 'Nachtactie', message: 'Vanavond 10% korting op alles!' }, { 'x-idempotency-key': 'campagne-test-1' });
  assert.equal(send.status, 200, JSON.stringify(send.data));
  const toA = await one(`select count(*)::int n from email_logs where template_key = 'promotion' and to_email = $1 and status in ('queued','sent','logged')`, [A.email]);
  assert.equal(toA.n, 0, 'unsubscribed customer gets nothing');
  const again = await call(admin, 'POST', 'send-marketing-email', { segment: 'alle', subject: 'Nachtactie', message: 'Vanavond 10% korting op alles!' }, { 'x-idempotency-key': 'campagne-test-1' });
  assert.equal(again.status, 409, 'campaign cannot be sent twice');
  const promo = await one(`select html from email_logs where template_key = 'promotion' and html is not null limit 1`);
  if (promo) assert.match(promo.html, /Afmelden/);
});

test('scheduled jobs need the cron secret or a staff login', async () => {
  assert.equal((await call(null, 'POST', 'scheduled-jobs?job=emails', {})).status, 401);
  assert.equal((await call(null, 'POST', 'scheduled-jobs?job=emails', {}, { 'x-cron-secret': 'fout' })).status, 401);
  const ok = await call(null, 'POST', 'scheduled-jobs?job=emails', {}, { 'x-cron-secret': 'harness-cron-secret' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await call(null, 'POST', 'scheduled-jobs?job=expire', {}, { 'x-cron-secret': 'harness-cron-secret' })).status, 200);
  assert.equal((await call(null, 'POST', 'scheduled-jobs?job=daily', {}, { 'x-cron-secret': 'harness-cron-secret' })).status, 200);
  assert.equal((await call(null, 'POST', 'abandoned-cart', {}, { 'x-cron-secret': 'harness-cron-secret' })).status, 200);
  const queued = await one(`select count(*)::int n from email_logs where status = 'queued' and send_after <= now()`);
  assert.equal(queued.n, 0, 'email worker processed the queue');
});

test('account: profile, password change, export, delete (GDPR)', async () => {
  const p = await call(B, 'PATCH', 'account', { name: 'Bram J.', marketingConsent: true });
  assert.equal(p.status, 200);
  assert.equal((await B.sb.rpc('get_me')).data.name, 'Bram J.');
  const wrong = await call(B, 'POST', 'account/password', { current: 'fout-fout', password: 'nieuw-wachtwoord-3' });
  assert.equal(wrong.status, 401);
  const pw = await call(B, 'POST', 'account/password', { current: 'ander-wachtwoord-2', password: 'nieuw-wachtwoord-3' });
  assert.equal(pw.status, 200, JSON.stringify(pw.data));
  B = await login('bram@example.com', 'nieuw-wachtwoord-3');
  const exp = await call(B, 'GET', 'account/export');
  assert.equal(exp.status, 200);
  assert.equal(exp.data.account.email, 'bram@example.com');
  assert.ok(exp.data.bestellingen.length >= 1);
  assert.ok(!JSON.stringify(exp.data).includes('anna@example.com'));
  const del = await call(B, 'DELETE', 'account', { password: 'nieuw-wachtwoord-3' });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal((await one(`select count(*)::int n from auth.users where email = 'bram@example.com'`)).n, 0);
  const c = await one(`select name, email, user_id, marketing_consent from customers where email like 'verwijderd+%' order by updated_at desc limit 1`);
  assert.equal(c.name, 'Verwijderd account');
  assert.equal(c.user_id, null);
  assert.equal(c.marketing_consent, false);
  const relogin = await client().auth.signInWithPassword({ email: 'bram@example.com', password: 'nieuw-wachtwoord-3' });
  assert.ok(relogin.error);
});

test('security: CORS allowlist, no stack traces, validation messages in Dutch', async () => {
  const pre = await fetch(`${gw.BASE}/functions/v1/cart`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null, 'unknown origin gets no CORS grant');
  const pre2 = await fetch(`${gw.BASE}/functions/v1/cart`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } });
  assert.equal(pre2.headers.get('access-control-allow-origin'), ORIGIN);
  const bad = await call(null, 'POST', 'cart/items', { productId: 'nope', qty: -1 });
  assert.equal(bad.status, 400);
  assert.ok(!/at |stack|\.ts/.test(JSON.stringify(bad.data)));
  const badJson = await fetch(`${gw.BASE}/functions/v1/create-order`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: '{not json' });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error, 'Ongeldige invoer.');
  const forged = await call({ sb: client(), token: gw.signJwt({ sub: crypto.randomUUID(), role: 'authenticated' }).replace(/.$/, 'x') }, 'GET', 'admin-management/dashboard');
  assert.equal(forged.status, 401, 'tampered token rejected');
});

// ═════════════ Inventory: statuses, overselling, restocking ═════════════
const guest = (): Actor => ({ sb: client() });
const fillerSlug = () => Object.keys(products).find((s) => products[s].stock == null && products[s].price_cents >= 150 && !/bier|wijn|alcohol/.test(s))!;
async function productDto(slug: string) { return (await client().rpc('get_product', { p_slug: slug })).data.product; }

test('inventory: sold out → badge data, cart refused; replenish → available again; low-stock threshold; hide when sold out', async () => {
  const admin = await adminActor();
  const slug = fillerSlug();
  const id = products[slug].id;
  await db.query(`update products set stock = 0 where id = $1`, [id]);
  let p = await productDto(slug);
  assert.equal(p.stockStatus, 'uitverkocht');
  assert.equal(p.available, false);
  assert.equal(p.unavailableReason, 'Uitverkocht');
  const g = guest();
  const add = await call(g, 'POST', 'cart/items', { productId: id, qty: 1, mode: 'set' });
  assert.equal(add.status, 409, 'server refuses a sold-out product');
  assert.match(add.data.error, /uitverkocht/i);
  // Still listed in the catalogue …
  const listed = (await client().rpc('list_products', { p_limit: 200 })).data.products.some((x: any) => x.id === id);
  assert.equal(listed, true, 'sold out stays visible by default');
  // … unless the administrator hides it.
  const hide = await call(admin, 'PATCH', `admin-management/products/${id}`, { hideWhenSoldOut: true });
  assert.equal(hide.status, 200, JSON.stringify(hide.data));
  assert.equal((await client().rpc('list_products', { p_limit: 200 })).data.products.some((x: any) => x.id === id), false, 'hidden from catalogue');
  assert.equal((await client().rpc('search_suggest', { p_q: products[slug].slug.split('-')[0] })).data.products.some((x: any) => x.id === id), false, 'hidden from search');
  // Replenish: +12 on top of the current stock; threshold 15 → "bijna uitverkocht".
  const rep = await call(admin, 'PATCH', `admin-management/products/${id}`, { addStock: 12, lowStockThreshold: 15 });
  assert.equal(rep.status, 200, JSON.stringify(rep.data));
  assert.equal(rep.data.stock, 12);
  assert.equal(rep.data.stock_status, 'bijna_uitverkocht');
  p = await productDto(slug);
  assert.equal(p.available, true);
  assert.equal(p.lowStock, 12);
  assert.equal((await client().rpc('list_products', { p_limit: 200 })).data.products.some((x: any) => x.id === id), true, 'back in the catalogue');
  assert.equal((await call(g, 'POST', 'cart/items', { productId: id, qty: 1, mode: 'set' })).status, 200, 'orderable again');
  // Marked unavailable by the administrator.
  await call(admin, 'PATCH', `admin-management/products/${id}`, { available: false });
  assert.equal((await productDto(slug)).stockStatus, 'niet_beschikbaar');
  await call(admin, 'PATCH', `admin-management/products/${id}`, { available: true, lowStockThreshold: 5, hideWhenSoldOut: false, stock: null });
  const mv = await one(`select reason, change from inventory_movements where product_id = $1 and reason = 'aangevuld' order by created_at desc limit 1`, [id]);
  assert.equal(mv.change, 12);
  await call(g, 'DELETE', 'cart');
  // A stale edit form must not overwrite stock changed by orders meanwhile.
  await db.query(`update products set stock = 7 where id = $1`, [id]);
  const full = (await call(admin, 'GET', `admin-management/products/${id}`)).data.product;
  const stale = await call(admin, 'PUT', `admin-management/products/${id}`, { name: full.name, categoryId: full.category_id, priceCents: full.price_cents, stock: 20, stockBase: 9 });
  assert.equal(stale.status, 409, JSON.stringify(stale.data));
  assert.equal((await one(`select stock from products where id = $1`, [id])).stock, 7);
  await db.query(`update products set stock = null where id = $1`, [id]);
});

test('inventory: simultaneous orders never sell more than the stock', async () => {
  await db.query(`delete from rate_limits`);
  const slug = Object.keys(products).find((s) => s !== fillerSlug() && products[s].stock == null && products[s].price_cents >= 100 && !/bier|wijn/.test(s))!;
  const id = products[slug].id;
  await db.query(`update products set stock = 3 where id = $1`, [id]);
  const buyers = Array.from({ length: 6 }, guest);
  for (const g of buyers) await fillCart(g, [[slug, 1], [fillerSlug(), qtyFor(fillerSlug())]]);
  const res = await Promise.all(buyers.map((g, i) => call(g, 'POST', 'create-order', checkoutBody(`koper${i}@example.com`), { 'x-idempotency-key': crypto.randomUUID() })));
  const ok = res.filter((r) => r.status === 200).length;
  assert.equal(ok, 3, res.map((r) => `${r.status} ${r.data.code ?? ''}`).join(', '));
  for (const r of res.filter((r) => r.status !== 200)) assert.equal(r.data.code, 'cart_issues');
  assert.equal((await one(`select stock from products where id = $1`, [id])).stock, 0, 'never negative');
  // The unpaid orders expire/fail → stock comes back exactly once, even if the failure is processed twice.
  for (const r of res.filter((r) => r.status === 200)) {
    await call(null, 'POST', `test-payment/${payId(r.data.checkoutUrl)}`, { outcome: 'failed' });
    await call(null, 'POST', `test-payment/${payId(r.data.checkoutUrl)}`, { outcome: 'failed' });
  }
  assert.equal((await one(`select stock from products where id = $1`, [id])).stock, 3);
  await db.query(`update products set stock = null where id = $1`, [id]);
  await db.query(`delete from rate_limits`);
});

test('inventory: refund with return restocks once; a later cancellation does not restock again', async () => {
  const admin = await adminActor();
  const slug = fillerSlug();
  const id = products[slug].id;
  await db.query(`update products set stock = 50 where id = $1`, [id]);
  const g = guest();
  const qty = qtyFor(slug);
  await fillCart(g, [[slug, qty]]);
  const o = await checkoutAndPay(g, 'retour@example.com');
  assert.equal((await one(`select stock from products where id = $1`, [id])).stock, 50 - qty);
  const r = await call(admin, 'POST', `refund-order/${o.number}`, { amountCents: 100, reason: 'Retour ontvangen', restock: true }, { 'x-idempotency-key': crypto.randomUUID() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await one(`select stock from products where id = $1`, [id])).stock, 50, 'restocked');
  const c = await call(admin, 'POST', `manage-order-status/${o.number}/cancel`, { reason: 'Test annulering' });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal((await one(`select stock from products where id = $1`, [id])).stock, 50, 'not restocked twice');
  await db.query(`update products set stock = null where id = $1`, [id]);
});

test('inventory: customers cannot change stock', async () => {
  const id = products[fillerSlug()].id;
  const asCustomer = await call(A, 'PATCH', `admin-management/products/${id}`, { addStock: 100 });
  assert.equal(asCustomer.status, 403);
  const anon = await call(null, 'PATCH', `admin-management/products/${id}`, { addStock: 100 });
  assert.equal(anon.status, 401);
  const direct = await A.sb.rpc('stock_status', {});
  assert.notEqual(direct.error, null);
});

// ═════════════ Analytics ═════════════
async function trackPost(body: unknown) {
  const r = await fetch(`${gw.BASE}/functions/v1/track`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: ORIGIN }, body: JSON.stringify(body) });
  return r.status;
}

test('analytics: events, active time, verified purchases, funnel and admin-only report', async () => {
  await db.query(`delete from rate_limits`);
  const admin = await adminActor();
  const s = crypto.randomUUID(), v = crypto.randomUUID(), view = crypto.randomUUID(), view2 = crypto.randomUUID();
  const slug = fillerSlug(), pid = products[slug].id;
  assert.equal(await trackPost({ s, v, d: 'mobile', l: '/', r: 'www.google.com', e: [{ t: 'page_view', id: view, p: '/?email=x@y.nl' }] }), 204);
  // Active time is capped by the time that really passed (here: ~0 s since the session started).
  assert.equal(await trackPost({ s, v, d: 'mobile', a: { id: view, sec: 120 } }), 204);
  let sess = await one(`select * from analytics_sessions where id = $1`, [s]);
  assert.ok(sess.active_seconds <= 6, `capped: ${sess.active_seconds}`);
  assert.equal(sess.referrer_host, 'www.google.com');
  assert.equal((await one(`select path from analytics_events where view_id = $1`, [view])).path, '/', 'query string dropped');
  await db.query(`update analytics_sessions set last_seen_at = now() - interval '20 seconds' where id = $1`, [s]);
  assert.equal(await trackPost({ s, v, d: 'mobile', a: { id: view, sec: 15 } }), 204);
  sess = await one(`select * from analytics_sessions where id = $1`, [s]);
  assert.ok(sess.active_seconds >= 15, `counted: ${sess.active_seconds}`);
  assert.equal(await trackPost({ s, v, d: 'mobile', e: [
    { t: 'product_click', pid, p: '/', list: 'home' }, { t: 'page_view', id: view2, p: `/product/${slug}` }, { t: 'product_view', pid, p: `/product/${slug}` },
    { t: 'add_to_cart', pid, q: 2 }, { t: 'checkout_started', p: '/afrekenen' }] }), 204);
  // Purchases cannot be sent by the browser.
  assert.equal(await trackPost({ s, e: [{ t: 'purchase', pid, q: 50 }] }), 400);
  assert.equal(await trackPost({ s, e: [{ t: 'order_completed' }] }), 400);
  assert.equal(await trackPost({ s: 'not-a-uuid' }), 400);
  assert.equal((await one(`select count(*)::int n from analytics_events where session_id = $1 and type in ('purchase','order_completed')`, [s])).n, 0);

  // A real paid order from this session → server writes the purchase events and unlinks the session from the order.
  const g = guest();
  await fillCart(g, [[slug, qtyFor(slug)]]);
  const r = await call(g, 'POST', 'create-order', checkoutBody('analytics@example.com'), { 'x-idempotency-key': crypto.randomUUID(), 'x-nd-session': s });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await one(`select analytics_session from orders where number = $1`, [r.data.number])).analytics_session, s);
  await call(null, 'POST', `test-payment/${payId(r.data.checkoutUrl)}`, { outcome: 'paid' });
  assert.equal((await one(`select analytics_session from orders where number = $1`, [r.data.number])).analytics_session, null, 'link removed');
  assert.equal((await one(`select count(*)::int n from analytics_events where session_id = $1 and type = 'order_completed'`, [s])).n, 1);
  assert.equal((await one(`select coalesce(sum(qty),0)::int n from analytics_events where session_id = $1 and type = 'purchase' and product_id = $2`, [s, pid])).n, qtyFor(slug));

  // Report: admins only, aggregated.
  const rep = await call(admin, 'GET', 'admin-management/analytics?range=today');
  assert.equal(rep.status, 200, JSON.stringify(rep.data));
  assert.ok(rep.data.overview.visits >= 1);
  assert.ok(rep.data.overview.pageViews >= 2);
  assert.ok(rep.data.funnel.orders >= 1 && rep.data.funnel.checkout >= 1 && rep.data.funnel.addToCart >= 1);
  assert.ok(rep.data.devices.mobile >= 1);
  const row = rep.data.products.find((x: any) => x.id === pid);
  assert.ok(row && row.views >= 1 && row.clicks >= 1 && row.added >= 2 && row.sold >= qtyFor(slug), JSON.stringify(row));
  assert.equal(row.conversion, 100);
  assert.ok(rep.data.series.length >= 1 && rep.data.pages.some((p: any) => p.path === '/'));
  for (const range of ['7d', '30d', '90d', 'all']) assert.equal((await call(admin, 'GET', `admin-management/analytics?range=${range}`)).status, 200);
  assert.equal((await call(A, 'GET', 'admin-management/analytics?range=7d')).status, 403, 'customers cannot read analytics');
  assert.equal((await call(null, 'GET', 'admin-management/analytics?range=7d')).status, 401, 'visitors cannot read analytics');
  assert.notEqual((await client().rpc('analytics_report', { p_from: '2020-01-01', p_to: '2030-01-01', p_bucket: 'day' })).error, null, 'RPC not exposed');
  // Direct table access as the API roles is denied.
  for (const role of ['anon', 'authenticated']) {
    await db.query('begin'); await db.query(`set local role ${role}`);
    await assert.rejects(db.query(`select * from analytics_events limit 1`), /permission denied/);
    await db.query('rollback');
  }
});

test('analytics: per-session event cap and rate limit', async () => {
  await db.query(`delete from rate_limits`);
  const s = crypto.randomUUID();
  await trackPost({ s, e: [{ t: 'page_view', id: crypto.randomUUID(), p: '/' }] });
  await db.query(`update analytics_sessions set event_count = 1500 where id = $1`, [s]);
  await trackPost({ s, e: [{ t: 'page_view', id: crypto.randomUUID(), p: '/x' }] });
  assert.equal((await one(`select count(*)::int n from analytics_events where session_id = $1`, [s])).n, 1, 'capped');
  let last = 204;
  for (let i = 0; i < 260 && last !== 429; i++) last = await trackPost({ s: crypto.randomUUID(), e: [] });
  assert.equal(last, 429, 'rate limited');
  await db.query(`delete from rate_limits`);
});

test('auth: signing up again with an existing address is recognisable (no second account)', async () => {
  const sb = client();
  const { data, error } = await sb.auth.signUp({ email: 'anna@example.com', password: 'iets-anders-123', options: { data: { name: 'Dubbel' } } });
  assert.equal(error, null);
  assert.deepEqual(data.user?.identities, [], 'existing address → user without identities (the website shows "account bestaat al")');
  assert.equal((await one(`select count(*)::int n from auth.users where lower(email) = 'anna@example.com'`)).n, 1);
});

// ═════════════ E-mail system (Resend) ═════════════
// The harness runs the real path: Auth → Send Email Hook (auth-email) → imitation Resend API (/__resend), and the
// order flow → email_logs → worker → imitation Resend. Recipients "ongeldig…" (422) and "tijdelijk…" (503 once) and
// POST /__harness/resend-down steer failures. Nothing is sent to a real address.
const resendOutbox = async (to?: string) => ((await (await fetch(`${gw.BASE}/__harness/resend`)).json()) as any[]).filter((m) => !to || m.to === to);
const emailLib = () => import('../supabase/functions/_shared/email.ts');
const ordersLib = () => import('../supabase/functions/_shared/orders.ts');
const mailRows = async (number: string) => (await db.query(
  `select template_key, status, subject from email_logs where order_id = (select id from orders where number = $1) order by created_at`, [number])).rows;
async function resendEvent(type: string, emailId: string, extra: object = {}, opts: { id?: string; ts?: number; secret?: string } = {}) {
  const body = JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: emailId, to: ['x@example.com'], ...extra } });
  const id = opts.id ?? `msg_${crypto.randomUUID()}`, ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const r = await fetch(`${gw.BASE}/functions/v1/resend-webhook`, { method: 'POST', body,
    headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': gw.signWebhook(opts.secret ?? gw.RESEND_WEBHOOK_SECRET, id, ts, body) } });
  return { status: r.status, data: await r.json().catch(() => null), id };
}
const anyProduct = () => Object.keys(products).find((s) => s.startsWith('red-bull')) ?? Object.keys(products)[0]!;
async function paidGuestOrder(email: string) {
  const g: Actor = { sb: client() };
  await fillCart(g, [[anyProduct(), qtyFor(anyProduct())]]);
  return checkoutAndPay(g, email);
}

test('email: sign-up sends a branded verification mail through Resend; the link is Supabase\'s and is never stored readable', async () => {
  const email = 'noor.bakker@example.com';
  const sb = client();
  const { error } = await sb.auth.signUp({ email, password: 'noor-wachtwoord-1', options: { data: { name: 'Noor Bakker' } } });
  assert.equal(error, null);
  const [sent] = await resendOutbox(email);
  assert.ok(sent, 'delivered to Resend');
  assert.equal(sent.subject, 'Bevestig je e-mailadres – Nachtdraken');
  const hash = (await (await fetch(`${gw.BASE}/__harness/mail`)).json()).filter((m: any) => m.to === email).at(-1).tokenHash;
  assert.ok(sent.html.includes(`/account/verifieren?token_hash=${hash}&amp;type=signup`), 'button links to our verify page with Supabase\'s token');
  assert.ok(sent.text.includes(`token_hash=${hash}`), 'plain-text version has the link');
  for (const s of ['Welkom bij Nachtdraken!', 'E-mailadres bevestigen', 'Hoi Noor', '1 uur geldig', 'nachtdraken-logo-email-on-dark.png']) assert.ok(sent.html.includes(s), s);
  if (gw.MAIL_MODE === 'resend') assert.match(sent.idempotencyKey, /^nd-/, 'idempotency key sent');
  else {
    assert.equal(sent.from, 'Nachtdraken <nachtdraken.test@gmail.example>', 'SMTP: sender is the mailbox itself');
    assert.equal(sent.replyTo, 'info@outlook.example', 'replies go to the reply-to address');
  }
  const log = await one(`select * from email_logs where to_email = $1 and template_key = 'auth_signup'`, [email]);
  assert.equal(log.status, 'sent');
  assert.equal(log.provider_message_id, sent.id);
  assert.equal(log.secure_content, null, 'real content wiped after sending');
  assert.ok(!log.html.includes(hash) && !log.text_body.includes(hash), 'the log never holds the token');
  assert.equal((await one(`select count(*)::int n from email_logs where to_email = $1 and template_key = 'welcome'`, [email])).n, 0, 'no welcome before verification');

  const v = await sb.auth.verifyOtp({ token_hash: hash, type: 'signup' });
  assert.equal(v.error, null);
  const me: Actor = { sb: authed(v.data.session!.access_token), token: v.data.session!.access_token };
  assert.equal((await one(`select status from email_logs where to_email = $1 and template_key = 'welcome'`, [email])).status, 'queued');
  const w = await call(me, 'POST', 'account/welcome-mail', {});
  assert.equal(w.data.sent, true);
  const welcome = (await resendOutbox(email)).filter((m) => m.subject === 'Welkom bij Nachtdraken!');
  assert.equal(welcome.length, 1);
  for (const s of ['Zo werkt sparen', '25 spaarpunten', 'Begin met shoppen', '€ 5 korting voor 100 punten']) assert.ok(welcome[0].html.includes(s), s);
  // Once per customer: asking again, or the address being "confirmed" again, sends nothing new.
  assert.equal((await call(me, 'POST', 'account/welcome-mail', {})).data.sent, false);
  await db.query(`update auth.users set email_confirmed_at = null where lower(email) = $1`, [email]);
  await db.query(`update auth.users set email_confirmed_at = now() where lower(email) = $1`, [email]);
  assert.equal((await one(`select count(*)::int n from email_logs where to_email = $1 and template_key = 'welcome'`, [email])).n, 1);

  await login(email, 'noor-wachtwoord-1');
  const reset = await client().auth.resetPasswordForEmail(email, { redirectTo: `${ORIGIN}/wachtwoord-herstellen` });
  assert.equal(reset.error, null);
  const r = (await resendOutbox(email)).find((m) => m.subject === 'Stel een nieuw wachtwoord in – Nachtdraken');
  assert.ok(r && /\/wachtwoord-herstellen\?token_hash=[0-9a-f]+&amp;type=recovery/.test(r.html), 'reset mail with Supabase recovery link');
});

test('email: Send Email Hook refuses unsigned calls; a failed send fails the sign-up instead of pretending', async () => {
  const body = JSON.stringify({ user: { email: 'x@example.com' }, email_data: { email_action_type: 'signup', token_hash: 'abc' } });
  const ts = Math.floor(Date.now() / 1000);
  const bad = await fetch(`${gw.BASE}/functions/v1/auth-email`, { method: 'POST', body, headers: { 'webhook-id': 'm1', 'webhook-timestamp': String(ts), 'webhook-signature': 'v1,AAAA' } });
  assert.equal(bad.status, 401);
  const old = await fetch(`${gw.BASE}/functions/v1/auth-email`, { method: 'POST', body,
    headers: { 'webhook-id': 'm1', 'webhook-timestamp': String(ts - 3600), 'webhook-signature': gw.signWebhook(gw.HOOK_SECRET, 'm1', ts - 3600, body) } });
  assert.equal(old.status, 401, 'replayed (old) request refused');
  const { error } = await client().auth.signUp({ email: 'ongeldig.adres@example.com', password: 'wachtwoord-123', options: { data: { name: 'X' } } });
  assert.ok(error, 'Resend refused the address → sign-up reports an error');
  assert.match(error!.message, /error sending confirmation email/i, 'the website maps this to a Dutch message');
  assert.equal((await one(`select status from email_logs where to_email = 'ongeldig.adres@example.com'`)).status, 'failed');
});

test('email: Resend outage during sign-up → mail queued and delivered later, link intact', async () => {
  await fetch(`${gw.BASE}/__harness/resend-down`, { method: 'POST', body: JSON.stringify({ down: true }) });
  const email = 'storing@example.com';
  const { error } = await client().auth.signUp({ email, password: 'wachtwoord-123', options: { data: { name: 'Sam' } } });
  await fetch(`${gw.BASE}/__harness/resend-down`, { method: 'POST', body: JSON.stringify({ down: false }) });
  assert.equal(error, null, 'temporary trouble does not block the sign-up');
  const row = await one(`select * from email_logs where to_email = $1`, [email]);
  assert.equal(row.status, 'queued');
  assert.ok(row.secure_content, 'kept for the retry');
  assert.equal((await resendOutbox(email)).length, 0);
  await db.query(`update email_logs set send_after = now() where id = $1`, [row.id]);
  await (await emailLib()).processEmailQueue(10, [row.id]);
  const [sent] = await resendOutbox(email);
  const hash = (await (await fetch(`${gw.BASE}/__harness/mail`)).json()).filter((m: any) => m.to === email).at(-1).tokenHash;
  assert.ok(sent.html.includes(hash), 'retried mail carries the real link');
  const after = await one(`select status, secure_content, html from email_logs where id = $1`, [row.id]);
  assert.equal(after.status, 'sent');
  assert.equal(after.secure_content, null);
  assert.ok(!after.html.includes(hash));
});

test('email: order steps — each e-mail once, payment mails only after the confirmed payment', async () => {
  const g: Actor = { sb: client() };
  await fillCart(g, [[anyProduct(), qtyFor(anyProduct())]]);
  const r = await call(g, 'POST', 'create-order', checkoutBody('stappen@example.com'), { 'x-idempotency-key': crypto.randomUUID() });
  assert.equal(r.status, 200);
  assert.deepEqual(await mailRows(r.data.number), [], 'nothing before the payment is confirmed');
  await call(null, 'POST', `test-payment/${payId(r.data.checkoutUrl)}`, { outcome: 'paid' });
  // A repeated provider notification (webhook retry) changes nothing.
  const { applyPaymentStatus } = await ordersLib();
  const pid = payId(r.data.checkoutUrl).split('?')[0]!;
  await applyPaymentStatus(pid, 'paid', 'test', {});
  await applyPaymentStatus(pid, 'paid', 'test', {});
  let rows = await mailRows(r.data.number);
  assert.deepEqual(rows.filter((m) => !m.template_key.startsWith('points')).map((m) => [m.template_key, m.status]),
    [['order_confirmation', 'sent'], ['payment_confirmation', 'sent']]);
  const box = await resendOutbox('stappen@example.com');
  assert.equal(box.length, 2);
  const received = box.find((m) => m.subject.startsWith('We hebben'))!, paid = box.find((m) => m.subject.startsWith('Je betaling'))!;
  assert.equal(received.subject, 'We hebben je bestelling ontvangen! – Nachtdraken');
  for (const s of ['Je bestelling is binnen!', r.data.number, 'Besteld op', 'per stuk', 'Bezorgkosten', 'Totaal', 'Dam 1', 'Betaald']) assert.ok(received.html.includes(s), s);
  assert.ok(received.text.includes('per stuk') || received.text.includes('p.st.'), 'plain-text has the products');
  assert.equal(paid.subject, 'Je betaling is ontvangen!');
  for (const s of ['Betaald bedrag', 'Betaalmethode', 'Betaling geslaagd']) assert.ok(paid.html.includes(s), s);

  const admin = await adminActor();
  for (const [status, subject] of [['preparing', 'We zijn met je bestelling bezig!'], ['ready', null], ['out_for_delivery', 'Je bestelling is onderweg!'], ['delivered', 'Je bestelling is bezorgd!']] as const) {
    assert.equal((await call(admin, 'POST', `manage-order-status/${r.data.number}/status`, { status })).status, 200);
    // A second click on the same status is refused and sends nothing.
    assert.equal((await call(admin, 'POST', `manage-order-status/${r.data.number}/status`, { status })).status, 409);
    if (subject) assert.equal((await resendOutbox('stappen@example.com')).filter((m) => m.subject === subject).length, 1, subject);
  }
  rows = await mailRows(r.data.number);
  for (const k of ['order_preparing', 'order_out_for_delivery', 'delivery_confirmation']) assert.equal(rows.filter((m) => m.template_key === k).length, 1, k);
  assert.ok(!rows.some((m) => m.template_key === 'order_status'), '"Klaar voor bezorging" sends nothing by default');
  const outbox = await resendOutbox('stappen@example.com');
  assert.ok(outbox.find((m) => m.subject === 'We zijn met je bestelling bezig!').html.includes('Je bestelling wordt klaargemaakt.'));
  assert.ok(outbox.find((m) => m.subject === 'Je bestelling is onderweg!').html.includes('Bijna bij je!'));
  assert.ok(outbox.find((m) => m.subject === 'Je bestelling is bezorgd!').html.includes('Geniet ervan!'));
});

test('email: cancellation mail with reason; "refund processed" only once the provider confirms it', async () => {
  const admin = await adminActor();
  const o = await paidGuestOrder('annuleer@example.com');
  assert.equal((await call(admin, 'POST', `manage-order-status/${o.number}/cancel`, { reason: 'Product helaas uitverkocht' })).status, 200);
  assert.equal((await call(admin, 'POST', `manage-order-status/${o.number}/cancel`, { reason: 'nog eens' })).status, 409);
  const out = await resendOutbox('annuleer@example.com');
  const cancel = out.filter((m) => m.subject === 'Je bestelling is geannuleerd');
  assert.equal(cancel.length, 1);
  assert.ok(cancel[0].html.includes('Product helaas uitverkocht') && cancel[0].html.includes('aparte bevestiging'));
  const refund = out.filter((m) => m.subject === 'Je terugbetaling is verwerkt');
  assert.equal(refund.length, 1, 'test payments are refunded at once → confirmed');
  assert.ok(refund[0].html.includes('Teruggestort'));

  // A provider that answers "pending" (as Mollie does): no mail until it reports "refunded"; then exactly one.
  const o2 = await paidGuestOrder('mollie-refund@example.com');
  const ord = await one(`select o.id, p.id pay from orders o join payments p on p.order_id = o.id where o.number = $1`, [o2.number]);
  await db.query(`insert into payment_refunds (order_id, payment_id, provider_refund_id, amount_cents, status) values ($1,$2,'re_test_pending',500,'pending')`, [ord.id, ord.pay]);
  const { notifyConfirmedRefunds } = await ordersLib();
  await notifyConfirmedRefunds(ord.id);
  assert.equal((await resendOutbox('mollie-refund@example.com')).filter((m) => m.subject === 'Je terugbetaling is verwerkt').length, 0, 'pending → nothing yet');
  await db.query(`update payment_refunds set status = 'refunded', confirmed_at = now() where provider_refund_id = 're_test_pending'`);
  await notifyConfirmedRefunds(ord.id);
  await notifyConfirmedRefunds(ord.id);   // repeated webhook
  assert.equal((await resendOutbox('mollie-refund@example.com')).filter((m) => m.subject === 'Je terugbetaling is verwerkt').length, 1);

  // Admin partial refund via the dashboard: the response says whether the provider already confirmed it.
  const o3 = await paidGuestOrder('deel-refund@example.com');
  const rr = await call(admin, 'POST', `refund-order/${o3.number}`, { amountCents: 100, reason: 'Beschadigd' }, { 'x-idempotency-key': crypto.randomUUID() });
  assert.equal(rr.status, 200, JSON.stringify(rr.data));
  assert.equal(rr.data.refundStatus, 'refunded');
  assert.equal((await resendOutbox('deel-refund@example.com')).filter((m) => m.subject === 'Je terugbetaling is verwerkt').length, 1);
});

test('email: permanent errors are not retried, temporary ones are; bad addresses are skipped', async () => {
  const { queueEmail, processEmailQueue } = await emailLib();
  const q = async (to: string) => (await queueEmail({ templateKey: 'support_received', to, vars: { naam: 'Test', ticketnummer: 1, onderwerp: 'Test' } }))!.id;
  const perm = await q('ongeldig@example.com');
  await processEmailQueue(5, [perm]);
  let m = await one(`select status, attempts, error from email_logs where id = $1`, [perm]);
  assert.equal(m.status, 'failed');
  assert.match(m.error, /weigert/);
  await processEmailQueue(5, [perm]);
  assert.equal((await one(`select attempts from email_logs where id = $1`, [perm])).attempts, 1, 'not retried');

  const syntax = await q('geen-adres');
  await processEmailQueue(5, [syntax]);
  m = await one(`select status, error from email_logs where id = $1`, [syntax]);
  assert.deepEqual([m.status, m.error], ['failed', 'Ongeldig e-mailadres']);

  const temp = await q('tijdelijk@example.com');
  await processEmailQueue(5, [temp]);
  m = await one(`select status, attempts, error, send_after > now() later from email_logs where id = $1`, [temp]);
  assert.equal(m.status, 'queued');
  assert.ok(m.later, 'retry scheduled with back-off');
  assert.match(m.error, /Tijdelijke fout/);
  await db.query(`update email_logs set send_after = now() where id = $1`, [temp]);
  await processEmailQueue(5, [temp]);
  assert.equal((await one(`select status from email_logs where id = $1`, [temp])).status, 'sent');
  assert.equal((await resendOutbox('tijdelijk@example.com')).length, 1, 'sent exactly once');
});

test('email: Resend webhooks — signed, deduplicated, statuses only move forward, hard bounces block the address', { skip: process.env.HARNESS_MAIL === 'smtp' && 'only with Resend' }, async () => {
  const o = await paidGuestOrder('webhook@example.com');
  const msgs = (await db.query(`select id, provider_message_id from email_logs where order_id = (select id from orders where number = $1) and status = 'sent' order by created_at`, [o.number])).rows;
  const [a, b] = msgs;
  assert.equal((await resendEvent('email.delivered', a.provider_message_id, {}, { secret: 'whsec_' + Buffer.from('verkeerd-geheim-verkeerd-geheim!').toString('base64') })).status, 401);
  assert.equal((await resendEvent('email.delivered', a.provider_message_id, {}, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401, 'old timestamp');
  const d1 = await resendEvent('email.delivered', a.provider_message_id);
  assert.equal(d1.status, 200);
  const again = await resendEvent('email.delivered', a.provider_message_id, {}, { id: d1.id });
  assert.equal(again.data.duplicate, true, 'same svix-id → ignored');
  assert.equal((await one(`select count(*)::int n from email_webhook_events where provider_message_id = $1`, [a.provider_message_id])).n, 1);
  let row = await one(`select status, delivered_at from email_logs where id = $1`, [a.id]);
  assert.equal(row.status, 'delivered');
  assert.ok(row.delivered_at);

  await resendEvent('email.bounced', b.provider_message_id, { bounce: { type: 'Permanent', subType: 'General', message: 'Mailbox does not exist' } });
  await resendEvent('email.delivered', b.provider_message_id);   // late / out of order
  row = await one(`select status, error from email_logs where id = $1`, [b.id]);
  assert.equal(row.status, 'bounced', 'a late "delivered" does not undo a bounce');
  assert.match(row.error, /permanent.*Mailbox does not exist/);
  // The next mail to that address is not sent at all.
  const admin = await adminActor();
  await call(admin, 'POST', `manage-order-status/${o.number}/status`, { status: 'preparing' });
  const prep = await one(`select status, error from email_logs where template_key = 'order_preparing' and order_id = (select id from orders where number = $1)`, [o.number]);
  assert.equal(prep.status, 'failed');
  assert.match(prep.error, /harde bounce/);
});

test('E-mailbeheer: overview, history per order and customer, details without secrets, safe manual resend', async () => {
  const admin = await adminActor();
  const ov = await call(admin, 'GET', 'admin-management/email/overview?days=30');
  assert.equal(ov.status, 200);
  for (const k of ['sent', 'delivered', 'failed', 'bounced', 'pending']) assert.equal(typeof ov.data.counts[k], 'number', k);
  assert.ok(ov.data.counts.failed >= 1);
  if (gw.MAIL_MODE === 'resend') assert.ok(ov.data.counts.delivered >= 1 && ov.data.counts.bounced >= 1);
  assert.equal(ov.data.setup.provider, gw.MAIL_MODE);
  assert.equal(ov.data.setup.hookSecret, true);

  const o = await paidGuestOrder('beheer-mail@example.com');
  const byOrder = await call(admin, 'GET', `admin-management/email/messages?order=${o.number}`);
  assert.ok(byOrder.data.messages.length >= 2 && byOrder.data.messages.every((m: any) => m.order_number === o.number));
  const noor = await one(`select id from customers where email = 'noor.bakker@example.com'`);
  const byCustomer = await call(admin, 'GET', `admin-management/email/messages?customer=${noor.id}`);
  const kinds = byCustomer.data.messages.map((m: any) => m.template_key);
  assert.ok(kinds.includes('auth_signup') && kinds.includes('welcome') && kinds.includes('auth_recovery'), kinds.join(','));
  const cust = await call(admin, 'GET', `admin-management/customers/${noor.id}`);
  assert.ok(cust.data.emails.some((m: any) => m.template_key === 'auth_signup'), 'customer page lists the sign-up mail too');

  const auth = byCustomer.data.messages.find((m: any) => m.template_key === 'auth_signup');
  const detail = await call(admin, 'GET', `admin-management/email/messages/${auth.id}`);
  assert.equal(detail.status, 200);
  assert.ok(!('secure_content' in detail.data), 'secret content never leaves the server');
  assert.ok(!/token_hash=[0-9a-f]{10,}/.test(detail.data.html), 'no usable link in the admin view');
  assert.equal(detail.data.canResend, false);
  assert.equal((await call(admin, 'POST', `admin-management/email/messages/${auth.id}/resend`, {})).status, 409);

  const conf = byOrder.data.messages.find((m: any) => m.template_key === 'order_confirmation');
  const before = { points: await one(`select count(*)::int n from loyalty_transactions`), status: await one(`select status, payment_status from orders where number = $1`, [o.number]) };
  const re = await call(admin, 'POST', `admin-management/email/messages/${conf.id}/resend`, {});
  assert.equal(re.status, 200, JSON.stringify(re.data));
  assert.equal(re.data.status, 'sent');
  assert.equal((await resendOutbox('beheer-mail@example.com')).filter((m) => m.subject.startsWith('We hebben je bestelling ontvangen')).length, 2);
  assert.equal((await one(`select resent_from from email_logs where id = $1`, [re.data.id])).resent_from, conf.id);
  assert.deepEqual({ points: await one(`select count(*)::int n from loyalty_transactions`), status: await one(`select status, payment_status from orders where number = $1`, [o.number]) }, before,
    'resending an e-mail repeats no business action');

  // Customers and visitors have no access.
  assert.equal((await call(A, 'GET', 'admin-management/email/overview')).status, 403);
  assert.equal((await call(null, 'GET', 'admin-management/email/overview')).status, 401);
  const denied = async (role: string, sql: string) => {
    await db.query('begin'); await db.query(`set local role ${role}`);
    await assert.rejects(db.query(sql), /permission denied/, `${role}: ${sql}`);
    await db.query('rollback');
  };
  for (const role of ['anon', 'authenticated']) {
    await denied(role, `select * from payment_refunds limit 1`);
    await denied(role, `select * from email_webhook_events limit 1`);
    // Not even staff (who may read the log through the API) can read the one-time links of unsent auth mails.
    await denied(role, `select secure_content from email_logs limit 1`);
  }
  await denied('anon', `select id from email_logs limit 1`);
  // A signed-in customer gets no rows (RLS: staff only).
  await db.query('begin'); await db.query(`set local role authenticated`);
  assert.equal((await db.query(`select id from email_logs`)).rowCount, 0);
  await db.query('rollback');
});

test('delivery: no free delivery — a large order still pays delivery costs, and no "gratis" promise is configured', async () => {
  assert.equal((await client().rpc('get_public_config')).data.delivery.freeDeliveryFromCents, 0);
  const g: Actor = { sb: client() };
  const slug = Object.keys(products).sort().find((s) => products[s].price_cents >= 300 && (products[s].stock == null || products[s].stock > 30))!;
  await fillCart(g, [[slug, Math.ceil(6000 / products[slug].price_cents)]]);
  const t = (await call(g, 'GET', 'cart')).data.totals;
  assert.ok(t.itemsTotalCents >= 6000, `items ${t.itemsTotalCents}`);
  assert.ok(t.deliveryFeeCents > 0, 'delivery is charged');
  assert.equal(t.amountToFreeDeliveryCents, 0);
  assert.equal((await one(`select active from discount_codes where upper(code) = 'GRATISBEZORGD'`)).active, false);
});
