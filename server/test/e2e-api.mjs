// End-to-end API test against the running dev server (http://localhost:8787).
// Usage (API + DB running): node server/test/e2e-api.mjs .dev-credentials
// Needs a staff/admin login in that file (ADMIN_EMAIL=…, ADMIN_PASSWORD=…). Temporarily opens the shop all day and restores the hours afterwards.
import { readFileSync } from 'node:fs';
const BASE = 'http://localhost:8787/api';
const creds = Object.fromEntries(readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => l.split('=')));

class Client {
  constructor(name) { this.name = name; this.jar = {}; }
  async req(method, path, body) {
    const headers = { 'x-requested-with': 'nachtdraken', cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const [k, ...v] = kv.split('='); this.jar[k] = v.join('='); }
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  }
  get(p) { return this.req('GET', p); } post(p, b = {}) { return this.req('POST', p, b); } put(p, b = {}) { return this.req('PUT', p, b); }
  patch(p, b = {}) { return this.req('PATCH', p, b); } del(p) { return this.req('DELETE', p); }
}

let pass = 0, fail = 0;
const ok = (cond, label, extra) => { if (cond) { pass++; console.log('  ✓', label); } else { fail++; console.log('  ✗', label, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''); } };
const step = (t) => console.log(`\n▶ ${t}`);
const ts = Date.now().toString(36);
const ADDR = { postcode: '1012 LG', houseNumber: '1' }; // Damrak 1, Amsterdam
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const admin = new Client('admin');
step('Admin login + open shop for testing');
let r = await admin.post('/auth/login', { email: creds.ADMIN_EMAIL, password: creds.ADMIN_PASSWORD });
ok(r.status === 200, 'admin login', r.data);
const settings = (await admin.get('/admin/settings')).data.settings;
const origHours = settings.hours;
r = await admin.put('/admin/settings/hours', { days: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '00:00', close: '23:59', closed: false })), lastOrderMinutesBeforeClose: 1 });
ok(r.status === 200, 'hours set to all-day', r.data);
r = await new Client('x').get('/admin/dashboard');
ok(r.status === 401 || r.status === 403, 'admin API blocked for anonymous', r.status);
r = await fetch(BASE + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
ok(r.status === 403, 'CSRF: foreign Origin rejected', r.status);

try {
  step('Catalogue & search');
  const guest = new Client('guest');
  r = await guest.get('/config'); ok(r.data.opening?.open === true, 'shop open', r.data.opening);
  r = await guest.get('/products?q=cola'); ok(r.data.products?.length > 0, `search "cola" → ${r.data.products?.length}`);
  const cola = r.data.products.find((p) => p.available && /cola/i.test(p.name));
  r = await guest.get('/products?category=chips&sort=price_asc');
  const all = (await guest.get('/products?limit=200')).data.products;
  const chips = all.find((p) => p.available && p.id !== cola.id && p.effectivePriceCents > 200);
  ok(cola.imageCredit && /^https:\/\//.test(cola.imageSourceUrl ?? '') && cola.imageLicense, 'product photo carries credit, source and licence', cola);
  { const cr = await guest.get('/image-credits'); ok(cr.status === 200 && cr.data.credits.length > 0, `image credits page lists ${cr.data.credits?.length} photos`); }
  const alcohol = all.find((p) => p.ageRestricted);
  ok(alcohol && !alcohol.available && alcohol.unavailableReason === 'Binnenkort online', '18+ product not orderable while alcohol disabled', alcohol);
  r = await guest.get('/products?q=sigaret'); ok(!r.data.products?.some((p) => p.categorySlug === 'tabak'), 'no tobacco in shop');
  r = await guest.get(`/products/${cola.slug}`); ok(r.status === 200 && r.data.product?.id === cola.id, 'product detail');

  step('Delivery check');
  r = await guest.post('/delivery/check', ADDR); ok(r.data.deliverable === true, `Damrak 1 deliverable (${r.data.zone?.name}, ${r.data.distanceM} m)`, r.data);
  r = await guest.post('/delivery/check', { postcode: '3011 AD', houseNumber: '40' }); ok(r.data.found && r.data.deliverable === false, 'Rotterdam not deliverable', r.data);
  r = await guest.post('/delivery/check', { postcode: '0000 AA', houseNumber: '1' }); ok(r.status === 400 || r.data.found === false, 'invalid postcode rejected', r.data);

  step('Guest cart + promo code');
  r = await guest.post('/cart/items', { productId: alcohol.id, qty: 1 }); ok(r.status >= 400, 'cannot add disabled 18+ product', r.data);
  r = await guest.post('/cart/items', { productId: cola.id, qty: 6 }); ok(r.status === 200, 'add cola ×6', r.data);
  r = await guest.post('/cart/items', { productId: chips.id, qty: 4, mode: 'add' }); ok(r.status === 200, `add ${chips.name} ×4`);
  r = await guest.put('/cart/code', { code: 'BESTAATNIET' }); ok(r.status >= 400, 'unknown code rejected', r.data);
  r = await guest.put('/cart/code', { code: 'welkom10' }); ok(r.status === 200, 'WELKOM10 applied', r.data);
  r = await guest.get('/cart'); const t1 = r.data.totals;
  ok(t1.codeDiscountCents > 0, `discount ${t1.codeDiscountCents}c on items ${t1.itemsTotalCents}c`, t1);
  const guestEmail = `gast-${ts}@example.test`;
  const checkoutBody = { name: 'Test Gast', email: guestEmail, phone: '0612345678', ...ADDR, addition: '', instructions: 'Bel aan bij 2e', paymentMethod: 'ideal', birthDate: null, marketingOptIn: false, saveAddress: false, acceptTerms: true };
  r = await guest.post('/checkout/preview', { ...ADDR }); ok(r.status === 200 && r.data.totals?.deliveryFeeCents >= 0, `preview: delivery ${r.data.totals?.deliveryFeeCents}c total ${r.data.totals?.totalCents}c`, r.data);
  r = await guest.post('/checkout', { ...checkoutBody, acceptTerms: false }); ok(r.status === 400, 'terms required', r.data);
  r = await guest.post('/checkout', { ...checkoutBody, postcode: '3011 AD', houseNumber: '40' }); ok(r.status >= 400 && r.data.code === 'out_of_area', 'out-of-area checkout refused', r.data);
  r = await guest.post('/checkout', checkoutBody); ok(r.status === 200 && r.data.checkoutUrl, `order ${r.data.number} created`, r.data);
  const g1 = r.data; const payId = g1.checkoutUrl.split('/testbetaling/')[1].split('?')[0];
  r = await guest.get(`/orders/${g1.number}?t=${g1.accessToken}`); ok(r.data.order?.status === 'awaiting_payment' || r.data.status === 'awaiting_payment', 'awaiting payment', r.data);
  r = await guest.get(`/orders/${g1.number}`); ok(r.status === 404 || r.status === 403, 'order not visible without token', r.status);
  r = await guest.post(`/test-payments/${payId}`, { outcome: 'paid' }); ok(r.data.event === 'paid', 'test payment paid', r.data);
  r = await guest.post(`/test-payments/${payId}`, { outcome: 'paid' }); ok(r.status === 409, 'payment cannot be completed twice', r.status);
  r = await guest.get(`/orders/${g1.number}?t=${g1.accessToken}`); const go = r.data.order ?? r.data;
  ok(go.status === 'new', `order status new, ETA ${go.etaAt ?? go.eta_at ?? '?'}`, go);
  r = await guest.get('/cart'); ok((r.data.totals?.lines?.length ?? 0) === 0, 'cart emptied after payment', r.data.totals?.lines?.length);

  step('Admin order workflow');
  r = await admin.get(`/admin/orders?q=${g1.number}`); const aRow = r.data.orders?.[0]; ok(aRow?.number === g1.number, 'order in admin list');
  for (const s of ['preparing', 'ready', 'out_for_delivery', 'delivered']) {
    r = await admin.post(`/admin/orders/${aRow.id}/status`, { status: s }); ok(r.status === 200, `status → ${s}`, r.data);
  }
  r = await admin.post(`/admin/orders/${aRow.id}/status`, { status: 'preparing' }); ok(r.status === 400 || r.status === 409, 'cannot go backwards', r.data);
  await sleep(6000);
  r = await admin.get(`/admin/email/messages?q=${encodeURIComponent(guestEmail)}`);
  const keys = r.data.messages.map((m) => m.template_key);
  ok(keys.includes('order_confirmation'), 'confirmation email logged', keys);
  ok(keys.includes('delivery_confirmation') && keys.includes('order_status'), 'status/delivered emails logged', keys);
  ok(r.data.messages.every((m) => ['sent', 'logged', 'queued', 'skipped'].includes(m.status)), 'no failed emails', r.data.messages.map((m) => m.status));

  step('Register with the guest e-mail → no auto-merge until verified');
  const cust = new Client('cust');
  r = await cust.post('/cart/items', { productId: cola.id, qty: 1 }); // anonymous cart should merge on register/login
  r = await cust.post('/auth/register', { name: 'Test Klant', email: guestEmail, password: 'GeheimWachtwoord1', phone: '0612345678', birthDate: null, marketing: true, acceptTerms: true });
  ok(r.status === 200, 'registered', r.data);
  r = await cust.get('/auth/me'); const me = r.data.user ?? r.data.me ?? r.data; ok(me?.email === guestEmail, 'session active', r.data);
  ok(me.theme === null, 'new account has no theme preference yet', me.theme);
  r = await cust.put('/account/theme', { theme: 'light' }); ok(r.status === 200, 'theme saved to account', r.data);
  r = await cust.get('/auth/me'); ok((r.data.user ?? r.data.me ?? r.data).theme === 'light', 'theme synced via /auth/me');
  r = await cust.put('/account/theme', { theme: 'blauw' }); ok(r.status === 400, 'invalid theme rejected', r.status);
  r = await admin.get(`/admin/customers?q=${encodeURIComponent(guestEmail)}`);
  ok(r.data.customers.length === 2, 'two separate profiles (guest + account) before verification', r.data.customers.map((c) => c.registered));
  const accountRow = r.data.customers.find((c) => c.registered);
  ok(accountRow.points_balance === 25, 'welcome points 25', accountRow.points_balance);
  await sleep(6000);
  r = await admin.get(`/admin/email/messages?q=${encodeURIComponent(guestEmail)}&template=verify_email`);
  const vmsg = (await admin.get(`/admin/email/messages/${r.data.messages[0].id}`)).data;
  const token = vmsg.html.match(/token=([A-Za-z0-9_-]+)/)?.[1];
  ok(!!token, 'verify link in email');
  r = await cust.post('/auth/verify', { token }); ok(r.status === 200, 'email verified', r.data);
  r = await cust.post('/auth/verify', { token }); ok(r.status === 400, 'verify token single-use', r.status);
  r = await admin.get(`/admin/customers?q=${encodeURIComponent(guestEmail)}`);
  ok(r.data.customers.length === 1 && r.data.customers[0].order_count === 1, 'guest order linked to account after verification', r.data.customers);
  r = await cust.get('/account/orders'); ok((r.data.orders ?? []).some((o) => o.number === g1.number), 'old guest order visible in account');
  ok(((await cust.get('/account/points')).data.balance ?? -1) === 25, 'guest order earned no points retroactively');

  step('Loyalty: earn on delivery, idempotent');
  r = await cust.get('/cart'); ok((r.data.totals?.lines?.length ?? 0) >= 1, 'anonymous cart kept after register', r.data.totals?.lines?.length);
  await cust.post('/cart/items', { productId: chips.id, qty: 6 });
  r = await cust.get('/cart'); const expectPts = r.data.totals.pointsToEarn; ok(expectPts > 0, `will earn ${expectPts} points`);
  r = await cust.post('/checkout', { ...checkoutBody, email: guestEmail }); ok(r.status === 200, `order ${r.data.number}`, r.data);
  const o2 = r.data; await cust.post(`/test-payments/${o2.checkoutUrl.split('/testbetaling/')[1].split('?')[0]}`, { outcome: 'paid' });
  const o2id = (await admin.get(`/admin/orders?q=${o2.number}`)).data.orders[0].id;
  r = await cust.get('/account/points'); ok(r.data.balance === 25, 'no points before delivery', r.data.balance);
  for (const s of ['preparing', 'ready', 'out_for_delivery', 'delivered']) await admin.post(`/admin/orders/${o2id}/status`, { status: s });
  await admin.post(`/admin/orders/${o2id}/status`, { status: 'delivered' });
  r = await cust.get('/account/points'); ok(r.data.balance === 25 + expectPts, `points after delivery = ${r.data.balance}`, r.data);
  const earnTx = (r.data.transactions ?? []).filter((t) => t.type === 'earn'); ok(earnTx.length === 1, 'exactly one earn transaction', earnTx.length);

  step('Loyalty: redeem, failed payment reverses, overdraft blocked');
  r = await admin.post(`/admin/customers/${accountRow.id}/points`, { points: 100, description: 'Testtegoed e2e' }); ok(r.status === 200, 'admin +100 points');
  const bal0 = (await cust.get('/account/points')).data.balance;
  const rewards = (await cust.get('/config')).data.rewards ?? (await cust.get('/config')).data.loyalty?.rewards;
  const r100 = rewards.find((x) => x.points_cost === 100), r500 = rewards.find((x) => x.points_cost === 500);
  await cust.post('/cart/items', { productId: chips.id, qty: 6 });
  r = await cust.put('/cart/reward', { rewardId: r500.id }); const over = r.status >= 400 || !!r.data.totals?.rewardError || (r.data.totals?.rewardDiscountCents ?? 0) === 0;
  ok(over, 'reward above balance not applied', r.data);
  r = await cust.post('/checkout', { ...checkoutBody, email: guestEmail }); const overCheckout = r.status;
  // The refused reward was removed from the cart, so checkout may proceed — but never with the reward or a points deduction.
  { const bal1 = (await cust.get('/account/points')).data.balance;
    ok(overCheckout !== 200 || bal1 === bal0, `insufficient points: reward not used at checkout (status ${overCheckout}, balance ${bal0} → ${bal1})`); }
  r = await cust.put('/cart/reward', { rewardId: r100.id }); ok(r.status === 200, 'reward 100 applied', r.data);
  r = await cust.post('/checkout', { ...checkoutBody, email: guestEmail }); const o3 = r.data; ok(r.status === 200, `order ${o3.number} with reward`, r.data);
  r = await cust.get('/account/points'); ok(r.data.balance === bal0 - 100, 'points deducted at checkout', r.data.balance);
  await cust.post(`/test-payments/${o3.checkoutUrl.split('/testbetaling/')[1].split('?')[0]}`, { outcome: 'failed' });
  r = await cust.get('/account/points'); ok(r.data.balance === bal0, 'points restored after failed payment', r.data.balance);

  step('Cancel paid order → refund + points back + stock released');
  const stockBefore = (await admin.get(`/admin/products/${chips.id}`)).data.product.stock;
  await cust.put('/cart/reward', { rewardId: r100.id });
  r = await cust.post('/checkout', { ...checkoutBody, email: guestEmail }); const o4 = r.data; ok(r.status === 200, `order ${o4.number}`, r.data);
  await cust.post(`/test-payments/${o4.checkoutUrl.split('/testbetaling/')[1].split('?')[0]}`, { outcome: 'paid' });
  const o4id = (await admin.get(`/admin/orders?q=${o4.number}`)).data.orders[0].id;
  r = await admin.post(`/admin/orders/${o4id}/cancel`, { reason: 'Test annulering' }); ok(r.status === 200, 'cancelled', r.data);
  r = await cust.get('/account/points'); ok(r.data.balance === bal0, 'redeemed points returned on cancel', r.data.balance);
  const stockAfter = (await admin.get(`/admin/products/${chips.id}`)).data.product.stock;
  ok(stockBefore == null || stockAfter === stockBefore, `stock restored (${stockBefore} → ${stockAfter})`);
  r = await admin.get(`/admin/orders/${o4id}`); ok(['refunded', 'partially_refunded'].includes(r.data.order?.payment_status), `payment ${r.data.order?.payment_status}`);

  step('Reorder + review');
  r = await cust.post(`/account/orders/${o2.number}/reorder`); ok(r.status === 200, 'reorder into cart', r.data);
  r = await cust.post(`/account/orders/${o2.number}/review`, { rating: 5, body: 'Supersnel bezorgd, top!' }); ok(r.status === 200, 'review submitted', r.data);
  r = await new Client('p').get('/home'); ok(!(r.data.reviews ?? []).some((x) => x.body === 'Supersnel bezorgd, top!'), 'review hidden until approved');

  step('Support');
  r = await guest.post('/contact', { name: 'Test Gast', email: guestEmail, orderNumber: g1.number, category: 'bestelling', subject: 'Vraag over mijn bestelling', message: 'Kunnen jullie de bon mailen?' });
  ok(r.status === 200, `ticket #${r.data.number ?? r.data.ticketNumber ?? '?'}`, r.data);
  const tk = (await admin.get('/admin/support?status=open')).data.tickets.find((t) => t.email === guestEmail);
  ok(tk?.order_number === g1.number, 'ticket linked to order');
  r = await admin.post(`/admin/support/${tk.id}/reply`, { body: 'Is verstuurd!', close: true }); ok(r.status === 200, 'staff reply sent');

  step('Admin CRUD + dashboard');
  r = await admin.get('/admin/dashboard?days=7'); ok(r.status === 200, 'dashboard', r.data);
  r = await admin.post('/admin/products', { name: `E2E testproduct ${ts}`, description: 'Test', categoryId: cola.categoryId, priceCents: 199, promoPriceCents: null, promoStartsAt: null, promoEndsAt: null, depositCents: 15, unitLabel: '330 ml', unitPriceLabel: '', points: 2, imageUrl: null, stock: 10, available: true, ageRestricted: false, isBundle: false, featured: false, isNew: true, tags: ['test'], sort: 0, bundleItems: [] });
  ok(r.status === 200 && r.data.id, 'product created', r.data);
  const np = r.data;
  r = await admin.patch(`/admin/products/${np.id}`, { available: false }); ok(r.status === 200, 'product hidden');
  r = await new Client('p').get(`/products?q=E2E testproduct ${ts}`); ok(!(r.data.products ?? []).some((p) => p.id === np.id && p.available), 'hidden product not orderable');
  r = await admin.del(`/admin/products/${np.id}`); ok(r.status === 200, 'product deleted (soft)');
  r = await admin.post('/admin/discount-codes', { code: `E2E${ts}`.toUpperCase().slice(0, 20), kind: 'fixed', value: 300, minOrderCents: 1000, startsAt: null, endsAt: null, maxUses: 1, maxUsesPerCustomer: 1, firstOrderOnly: false, active: true, description: '' });
  ok(r.status === 200, 'discount code created', r.data); await admin.del(`/admin/discount-codes/${r.data.id}`);
  r = await admin.put('/admin/settings/legal', { alcoholSalesEnabled: true, alcoholLicence: '' }); ok(r.status === 400, 'alcohol cannot be enabled without licence', r.data);
  r = await cust.get('/admin/dashboard'); ok(r.status === 403, 'customer cannot access admin API', r.status);
  r = await cust.get('/account/export'); ok(r.status === 200 && JSON.stringify(r.data).includes(guestEmail), 'GDPR export');
} finally {
  step('Restore opening hours');
  r = await admin.put('/admin/settings/hours', origHours); ok(r.status === 200, 'hours restored');
  console.log(`\n${pass} passed, ${fail} failed`);
}
