import { Hono } from 'hono';
import { z } from 'zod';
import { one, q, pool } from '../db.js';
import { env } from '../env.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors.js';
import { body, clientIp, rateLimit, zEmail, zPhone, zDate, zUuid, type Env } from '../lib/http.js';
import { sha256 } from '../lib/security.js';
import { normalizePostcode } from '../lib/format.js';
import { getCart, cartItems, ensureCustomerForUser } from '../services/cart.js';
import { coverageFor, GeocoderUnavailable, lookupAddress, lookupPostcode, reverseGeocode } from '../services/delivery.js';
import { createOrder, STATUS_LABELS, syncPayment, applyPaymentStatus } from '../services/orders.js';
import { activeProvider } from '../services/payments.js';
import { priceCart, promoActive } from '../services/pricing.js';
import { getSettings, openingState } from '../services/settings.js';
import { logEvent } from '../services/crm.js';
import { queueEmail } from '../services/email.js';

export const publicRoutes = new Hono<Env>();

const PRODUCT_SELECT = `
  SELECT p.*, c.slug AS category_slug, c.name AS category_name, c.restriction, c.active AS category_active
    FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

export function productDto(p: any, alcoholEnabled: boolean, now = new Date()) {
  const promo = promoActive(p, now);
  const eff = promo ? p.promo_price_cents : p.price_cents;
  let unavailableReason: string | null = null;
  if (!p.available || p.category_active === false) unavailableReason = 'Niet beschikbaar';
  else if (p.restriction === 'tobacco') unavailableReason = 'Niet online verkrijgbaar';
  else if (p.age_restricted && !alcoholEnabled) unavailableReason = 'Binnenkort online';
  else if (p.stock != null && p.stock <= 0) unavailableReason = 'Uitverkocht';
  return {
    id: p.id, slug: p.slug, name: p.name, description: p.description,
    categoryId: p.category_id, categorySlug: p.category_slug, categoryName: p.category_name,
    priceCents: p.price_cents, effectivePriceCents: eff, promo, promoEndsAt: promo ? p.promo_ends_at : null,
    discountPercent: promo ? Math.round((1 - p.promo_price_cents / p.price_cents) * 100) : 0,
    depositCents: p.deposit_cents, unitLabel: p.unit_label, unitPriceLabel: p.unit_price_label, points: p.points,
    imageUrl: p.image_url, imageCredit: p.image_credit || null, imageSourceUrl: p.image_source_url || null, imageLicense: p.image_license || null,
    available: !unavailableReason, unavailableReason,
    lowStock: p.stock != null && p.stock > 0 && p.stock <= 5 ? p.stock : null, maxQty: p.stock != null ? Math.min(99, Math.max(0, p.stock)) : 99,
    ageRestricted: p.age_restricted, isBundle: p.is_bundle, isNew: p.is_new, featured: p.featured, tags: p.tags,
  };
}

const visible = `p.deleted_at IS NULL AND coalesce(c.active, true) AND coalesce(c.restriction, '') <> 'tobacco'`;

// ───────────── Config & homepage ─────────────
publicRoutes.get('/config', async (c) => {
  const s = await getSettings();
  const zones = await q<any>(`SELECT name, max_distance_m, fee_cents, min_order_cents, eta_minutes FROM delivery_zones WHERE active ORDER BY max_distance_m`);
  const rewards = await q<any>(`SELECT id, name, points_cost, discount_cents FROM loyalty_rewards WHERE active ORDER BY points_cost`);
  // A category without its own image shows the packshot of its first featured (or first) product.
  const categories = await q<any>(`SELECT c.id, c.slug, c.name, c.color, c.restriction,
      coalesce(c.image_url, (SELECT p.image_url FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL AND p.available
                               AND coalesce(p.image_url, '') <> '' ORDER BY p.featured DESC, p.sort, p.name LIMIT 1)) AS image_url
    FROM categories c WHERE c.active AND coalesce(c.restriction,'') <> 'tobacco' ORDER BY c.sort, c.name`);
  return c.json({
    store: s.store, hours: s.hours, opening: openingState(s),
    delivery: { freeDeliveryFromCents: s.delivery.freeDeliveryFromCents, zones },
    loyalty: { enabled: s.loyalty.enabled, welcomePoints: s.loyalty.welcomePoints, rewards },
    homepage: { heroTitle: s.homepage.heroTitle, heroSubtitle: s.homepage.heroSubtitle, announcement: s.homepage.announcement },
    alcoholSalesEnabled: s.legal.alcoholSalesEnabled,
    payments: { provider: activeProvider(), methods: ['ideal', 'creditcard', 'applepay', 'bancontact'] },
    categories,
  });
});

publicRoutes.get('/home', async (c) => {
  const s = await getSettings();
  const user = c.get('user');
  const dto = (rows: any[]) => rows.map((r) => productDto(r, s.legal.alcoholSalesEnabled));
  const banners = await q<any>(`SELECT id, title, subtitle, cta_label, cta_href, image_url, theme FROM banners
                                 WHERE active AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now()) ORDER BY sort`);
  const deals = s.homepage.showDeals ? await q(`${PRODUCT_SELECT} WHERE ${visible} AND p.available AND p.promo_price_cents IS NOT NULL AND p.promo_price_cents < p.price_cents
      AND (p.promo_starts_at IS NULL OR p.promo_starts_at <= now()) AND (p.promo_ends_at IS NULL OR p.promo_ends_at > now()) ORDER BY p.sort, p.name LIMIT 12`) : [];
  const bestsellers = await q(`${PRODUCT_SELECT} LEFT JOIN (
        SELECT oi.product_id, sum(oi.qty) n FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.payment_status = 'paid' AND o.created_at > now() - interval '30 days' GROUP BY oi.product_id) s ON s.product_id = p.id
      WHERE ${visible} AND p.available AND NOT p.is_bundle ORDER BY coalesce(s.n,0) DESC, p.featured DESC, p.sort LIMIT 12`);
  const featuredIds = s.homepage.featuredProductIds.filter((x) => /^[0-9a-f-]{36}$/.test(x));
  const featured = featuredIds.length ? await q(`${PRODUCT_SELECT} WHERE ${visible} AND p.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], p.id)`, [featuredIds])
    : await q(`${PRODUCT_SELECT} WHERE ${visible} AND p.featured ORDER BY p.sort LIMIT 12`);
  const fresh = s.homepage.showNew ? await q(`${PRODUCT_SELECT} WHERE ${visible} AND p.is_new ORDER BY p.created_at DESC LIMIT 12`) : [];
  const bundles = s.homepage.showBundles ? await q(`${PRODUCT_SELECT} WHERE ${visible} AND p.is_bundle ORDER BY p.sort LIMIT 8`) : [];
  let again: any[] = [];
  if (user) {
    again = await q(`${PRODUCT_SELECT} JOIN (
        SELECT oi.product_id, sum(oi.qty) n FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN customers cu ON cu.id = o.customer_id
         WHERE cu.user_id = $1 AND o.payment_status IN ('paid','partially_refunded') GROUP BY oi.product_id) mine ON mine.product_id = p.id
      WHERE ${visible} ORDER BY mine.n DESC LIMIT 12`, [user.id]);
  }
  const reviews = s.homepage.showReviews ? await q(`SELECT author, city, rating, body FROM reviews WHERE approved ORDER BY created_at DESC LIMIT 6`) : [];
  const faqs = await q(`SELECT question, answer FROM faqs WHERE active ORDER BY sort`);
  const rating = await one<any>(`SELECT round(avg(rating)::numeric, 1)::float avg, count(*)::int n FROM reviews WHERE approved`);
  return c.json({ banners, deals: dto(deals), bestsellers: dto(bestsellers), featured: dto(featured), fresh: dto(fresh), bundles: dto(bundles), again: dto(again), reviews, faqs, rating });
});

// ───────────── Catalogue ─────────────
publicRoutes.get('/products', async (c) => {
  const s = await getSettings();
  const qs = c.req.query();
  const where = [visible];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('$?', `$${params.length}`)); };
  if (qs.category) add(`c.slug = $?`, qs.category);
  if (qs.q) add(`(p.name ILIKE $? OR p.description ILIKE $1 OR array_to_string(p.tags, ' ') ILIKE $1)`.replace(/\$1/g, `$${params.length + 1}`), `%${qs.q.trim()}%`);
  if (qs.deals === '1') where.push(`p.promo_price_cents IS NOT NULL AND p.promo_price_cents < p.price_cents AND (p.promo_starts_at IS NULL OR p.promo_starts_at <= now()) AND (p.promo_ends_at IS NULL OR p.promo_ends_at > now())`);
  if (qs.instock === '1') where.push(`p.available AND (p.stock IS NULL OR p.stock > 0)`);
  if (qs.points === '1') where.push(`p.points > 0`);
  if (qs.bundles === '1') where.push(`p.is_bundle`);
  if (qs.new === '1') where.push(`p.is_new`);
  if (qs.age === '0') where.push(`NOT p.age_restricted`);
  const effective = `CASE WHEN p.promo_price_cents IS NOT NULL AND p.promo_price_cents < p.price_cents AND (p.promo_starts_at IS NULL OR p.promo_starts_at <= now()) AND (p.promo_ends_at IS NULL OR p.promo_ends_at > now()) THEN p.promo_price_cents ELSE p.price_cents END`;
  if (qs.min && /^\d+$/.test(qs.min)) add(`${effective} >= $?`, Number(qs.min));
  if (qs.max && /^\d+$/.test(qs.max)) add(`${effective} <= $?`, Number(qs.max));
  const sorts: Record<string, string> = {
    populair: `coalesce((SELECT sum(oi.qty) FROM order_items oi WHERE oi.product_id = p.id), 0) DESC, p.sort, p.name`,
    prijs_op: `${effective} ASC, p.name`, prijs_af: `${effective} DESC, p.name`, naam: `p.name ASC`,
    nieuw: `p.created_at DESC`, korting: `(p.price_cents - ${effective})::float / greatest(p.price_cents,1) DESC, p.name`,
  };
  const order = sorts[qs.sort ?? 'populair'] ?? sorts.populair;
  const limit = Math.min(Number(qs.limit) || 60, 200);
  const offset = Math.max(0, Number(qs.offset) || 0);
  const rows = await q(`${PRODUCT_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limit + 1} OFFSET ${offset}`, params);
  return c.json({ products: rows.slice(0, limit).map((r) => productDto(r, s.legal.alcoholSalesEnabled)), hasMore: rows.length > limit });
});

// Attribution page (/beeldverantwoording): every visible product photo that carries a credit.
publicRoutes.get('/image-credits', async (c) => {
  const rows = await q<any>(`SELECT p.name, p.slug, p.image_url, p.image_credit, p.image_source_url, p.image_license FROM products p
                               LEFT JOIN categories c ON c.id = p.category_id WHERE ${visible} AND p.image_credit <> '' ORDER BY p.name`);
  return c.json({ credits: rows.map((r) => ({ name: r.name, slug: r.slug, imageUrl: r.image_url, credit: r.image_credit,
    sourceUrl: r.image_source_url || null, license: r.image_license || null })) });
});

publicRoutes.get('/products/:slug', async (c) => {
  const s = await getSettings();
  const p = await one(`${PRODUCT_SELECT} WHERE ${visible} AND p.slug = $1`, [c.req.param('slug')]);
  if (!p) throw notFound('Dit product bestaat niet (meer).');
  const related = await q(`${PRODUCT_SELECT} WHERE ${visible} AND p.available AND p.category_id = $1 AND p.id <> $2 ORDER BY p.featured DESC, random() LIMIT 8`, [p.category_id, p.id]);
  const bundleItems = p.is_bundle ? await q(`SELECT pr.name, pr.slug, b.qty FROM bundle_items b JOIN products pr ON pr.id = b.product_id WHERE b.bundle_id = $1`, [p.id]) : [];
  return c.json({ product: productDto(p, s.legal.alcoholSalesEnabled), related: related.map((r) => productDto(r, s.legal.alcoholSalesEnabled)), bundleItems });
});

publicRoutes.get('/search/suggest', async (c) => {
  const s = await getSettings();
  const term = (c.req.query('q') ?? '').trim();
  if (term.length < 1) {
    const popular = await q(`${PRODUCT_SELECT} WHERE ${visible} AND p.featured ORDER BY p.sort LIMIT 6`);
    return c.json({ products: popular.map((r) => productDto(r, s.legal.alcoholSalesEnabled)), categories: [], popular: true });
  }
  const like = `%${term}%`;
  const products = await q(`${PRODUCT_SELECT} WHERE ${visible} AND (p.name ILIKE $1 OR array_to_string(p.tags,' ') ILIKE $1)
                             ORDER BY (p.name ILIKE $2) DESC, p.available DESC, p.name LIMIT 8`, [like, `${term}%`]);
  const categories = await q(`SELECT slug, name FROM categories WHERE active AND coalesce(restriction,'') <> 'tobacco' AND name ILIKE $1 LIMIT 3`, [like]);
  return c.json({ products: products.map((r) => productDto(r, s.legal.alcoholSalesEnabled)), categories, popular: false });
});

// ───────────── Delivery area ─────────────
const checkSchema = z.object({
  postcode: z.string().optional(), houseNumber: z.string().optional(), addition: z.string().optional(),
  lat: z.number().optional(), lng: z.number().optional(),
});
publicRoutes.post('/delivery/check', async (c) => {
  await rateLimit(`delivery:${clientIp(c)}`, 60, 300);
  const b = await body(c, checkSchema);
  try {
    if (b.lat != null && b.lng != null) {
      const addr = await reverseGeocode(b.lat, b.lng);
      if (!addr) return c.json({ found: false, message: 'We konden geen adres vinden op jouw locatie. Vul je postcode in.' });
      const cov = await coverageFor(addr, addr.postcode);
      return c.json({ found: true, address: addr, ...cov });
    }
    if (b.postcode && b.houseNumber) {
      const addr = await lookupAddress(b.postcode, b.houseNumber, b.addition ?? '');
      if (!addr) return c.json({ found: false, message: 'Dit adres kunnen we niet vinden. Controleer je postcode en huisnummer.' });
      const cov = await coverageFor(addr, addr.postcode);
      return c.json({ found: true, address: addr, ...cov });
    }
    if (b.postcode) {
      const pc = await lookupPostcode(b.postcode);
      if (!pc) return c.json({ found: false, message: 'Deze postcode bestaat niet. Controleer je invoer.' });
      const cov = await coverageFor(pc, pc.postcode);
      return c.json({ found: true, address: { postcode: pc.postcode, city: pc.city }, ...cov });
    }
    throw badRequest('Vul je postcode in.');
  } catch (e) {
    if (e instanceof GeocoderUnavailable) throw new HttpError(503, e.message, 'geocoder');
    throw e;
  }
});

// ───────────── Cart ─────────────
async function cartResponse(c: any, extra: { zone?: any } = {}) {
  const cart = await getCart(c, false);
  if (!cart) return { items: [], totals: await priceCart({ items: [] }), code: null, rewardId: null };
  const items = await cartItems(cart.id);
  const user = c.get('user');
  const registeredCustomerId = user ? cart.customer_id : null;
  const totals = await priceCart({ items: items.map((i) => ({ productId: i.product_id, qty: i.qty })), customerId: cart.customer_id, email: cart.email,
    registeredCustomerId, code: cart.discount_code, rewardId: cart.reward_id, zone: extra.zone ?? null });
  return { totals, code: cart.discount_code, rewardId: cart.reward_id };
}

publicRoutes.get('/cart', async (c) => c.json(await cartResponse(c)));

publicRoutes.post('/cart/items', async (c) => {
  const b = await body(c, z.object({ productId: zUuid, qty: z.number().int().min(0).max(99), mode: z.enum(['set', 'add']).default('set') }));
  const cart = (await getCart(c, true))!;
  const p = await one<any>(`SELECT p.id, p.stock, p.available, p.deleted_at, p.age_restricted, c.restriction FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = $1`, [b.productId]);
  if (!p || p.deleted_at) throw notFound('Dit product bestaat niet (meer).');
  const current = (await one<{ qty: number }>(`SELECT qty FROM cart_items WHERE cart_id = $1 AND product_id = $2`, [cart.id, b.productId]))?.qty ?? 0;
  let qty = b.mode === 'add' ? current + b.qty : b.qty;
  if (qty > 0) {
    const s = await getSettings();
    if (!p.available || p.restriction === 'tobacco') throw conflict('Dit product is momenteel niet beschikbaar.');
    if (p.age_restricted && !s.legal.alcoholSalesEnabled) throw conflict('Dit product is (nog) niet online te bestellen.');
    if (p.stock != null && qty > p.stock) {
      if (p.stock <= 0) throw conflict('Dit product is uitverkocht.');
      qty = p.stock;
    }
    qty = Math.min(qty, 99);
    await q(`INSERT INTO cart_items (cart_id, product_id, qty) VALUES ($1,$2,$3) ON CONFLICT (cart_id, product_id) DO UPDATE SET qty = EXCLUDED.qty`, [cart.id, b.productId, qty]);
  } else {
    await q(`DELETE FROM cart_items WHERE cart_id = $1 AND product_id = $2`, [cart.id, b.productId]);
  }
  await q(`UPDATE carts SET updated_at = now(), abandoned_email_at = NULL WHERE id = $1`, [cart.id]);
  return c.json(await cartResponse(c));
});

publicRoutes.delete('/cart', async (c) => {
  const cart = await getCart(c, false);
  if (cart) {
    await q(`DELETE FROM cart_items WHERE cart_id = $1`, [cart.id]);
    await q(`UPDATE carts SET discount_code = NULL, reward_id = NULL, updated_at = now() WHERE id = $1`, [cart.id]);
  }
  return c.json(await cartResponse(c));
});

publicRoutes.put('/cart/code', async (c) => {
  const b = await body(c, z.object({ code: z.string().trim().max(40).nullable() }));
  const cart = (await getCart(c, true))!;
  if (b.code) {
    await rateLimit(`code:${clientIp(c)}`, 20, 600);
    const exists = await one(`SELECT 1 FROM discount_codes WHERE upper(code) = upper($1)`, [b.code]);
    if (!exists) throw badRequest('Deze kortingscode bestaat niet of is niet meer geldig.');
  }
  await q(`UPDATE carts SET discount_code = $2, updated_at = now() WHERE id = $1`, [cart.id, b.code ? b.code.toUpperCase() : null]);
  const res = await cartResponse(c);
  if (b.code && res.totals.codeError) {
    // Keep the code only when it can apply; tell the customer why it cannot.
    await q(`UPDATE carts SET discount_code = NULL WHERE id = $1`, [cart.id]);
    throw badRequest(res.totals.codeError);
  }
  return c.json(res);
});

publicRoutes.put('/cart/reward', async (c) => {
  const b = await body(c, z.object({ rewardId: zUuid.nullable() }));
  const cart = (await getCart(c, true))!;
  if (b.rewardId && !c.get('user')) throw badRequest('Log in om je spaarpunten te gebruiken.');
  await q(`UPDATE carts SET reward_id = $2, updated_at = now() WHERE id = $1`, [cart.id, b.rewardId]);
  const res = await cartResponse(c);
  if (b.rewardId && res.totals.rewardError) {
    await q(`UPDATE carts SET reward_id = NULL WHERE id = $1`, [cart.id]);
    throw badRequest(res.totals.rewardError);
  }
  return c.json(res);
});

// ───────────── Checkout ─────────────
publicRoutes.post('/checkout/preview', async (c) => {
  const b = await body(c, z.object({ postcode: z.string(), houseNumber: z.string(), addition: z.string().default('') }));
  let address, coverage = null;
  try {
    address = await lookupAddress(b.postcode, b.houseNumber, b.addition);
  } catch (e) {
    if (e instanceof GeocoderUnavailable) throw new HttpError(503, e.message, 'geocoder');
    throw e;
  }
  if (address) coverage = await coverageFor(address, address.postcode);
  const res = await cartResponse(c, { zone: coverage?.deliverable ? coverage.zone : null });
  return c.json({ ...res, address, coverage });
});

const checkoutSchema = z.object({
  name: z.string().trim().min(2, 'Vul je naam in.').max(120),
  email: zEmail,
  phone: zPhone,
  postcode: z.string().refine((v) => !!normalizePostcode(v), 'Vul een geldige postcode in, bijvoorbeeld 1012 AB.'),
  houseNumber: z.string().trim().regex(/^\d{1,5}$/, 'Vul een geldig huisnummer in.'),
  addition: z.string().trim().max(10).default(''),
  instructions: z.string().trim().max(500).default(''),
  paymentMethod: z.enum(['ideal', 'creditcard', 'applepay', 'bancontact']),
  birthDate: zDate.nullable().default(null),
  marketingOptIn: z.boolean().default(false),
  saveAddress: z.boolean().default(false),
  acceptTerms: z.boolean(),
});

publicRoutes.post('/checkout', async (c) => {
  await rateLimit(`checkout:${clientIp(c)}`, 15, 600);
  const b = await body(c, checkoutSchema);
  const user = c.get('user');
  if (user) await ensureCustomerForUser(user);
  const cart = await getCart(c, false);
  if (!cart) throw badRequest('Je winkelmandje is leeg.');
  const res = await createOrder({
    cartId: cart.id, userId: user?.id ?? null, ...b, code: cart.discount_code, rewardId: user ? cart.reward_id : null,
  });
  return c.json(res);
});

// ───────────── Order tracking ─────────────
publicRoutes.get('/orders/:number', async (c) => {
  const number = c.req.param('number');
  const token = c.req.query('t');
  const user = c.get('user');
  const o = await one<any>(`SELECT o.*, cu.user_id FROM orders o JOIN customers cu ON cu.id = o.customer_id WHERE o.number = $1`, [number]);
  const allowed = o && ((token && sha256(token) === o.access_token_hash) || (user && (user.id === o.user_id || user.role !== 'customer')));
  if (!o || !allowed) throw notFound('We kunnen deze bestelling niet vinden.');
  // Returning from the payment page: ask the provider directly (the webhook may not have arrived yet).
  if (o.status === 'awaiting_payment' && c.req.query('betaald')) {
    const pay = await one<any>(`SELECT provider, provider_payment_id FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, [o.id]);
    if (pay?.provider === 'mollie') { try { await syncPayment(pay.provider_payment_id); } catch (e) { console.error(e); } }
  }
  const fresh = (await one<any>(`SELECT * FROM orders WHERE id = $1`, [o.id]))!;
  const items = await q(`SELECT name, unit_label, qty, unit_price_cents, original_price_cents, deposit_cents, line_total_cents, age_restricted FROM order_items WHERE order_id = $1 ORDER BY id`, [o.id]);
  const history = await q(`SELECT status, note, created_at FROM order_status_history WHERE order_id = $1 ORDER BY created_at`, [o.id]);
  const pay = await one<any>(`SELECT checkout_url, status FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, [o.id]);
  const s = await getSettings();
  return c.json({
    number: fresh.number, status: fresh.status, statusLabel: STATUS_LABELS[fresh.status], paymentStatus: fresh.payment_status,
    paymentMethod: fresh.payment_method, createdAt: fresh.created_at, paidAt: fresh.paid_at, deliveredAt: fresh.delivered_at,
    estimatedDeliveryAt: fresh.estimated_delivery_at, cancelReason: fresh.cancel_reason,
    contactName: fresh.contact_name, contactEmail: fresh.contact_email,
    address: { street: fresh.street, houseNumber: fresh.house_number, addition: fresh.addition, postcode: fresh.postcode, city: fresh.city },
    instructions: fresh.instructions, items, history: history.map((h: any) => ({ ...h, label: STATUS_LABELS[h.status] ?? h.status })),
    totals: {
      itemsTotalCents: fresh.items_total_cents, depositTotalCents: fresh.deposit_total_cents, codeDiscountCents: fresh.code_discount_cents,
      rewardDiscountCents: fresh.reward_discount_cents, deliveryFeeCents: fresh.delivery_fee_cents, totalCents: fresh.total_cents,
    },
    pointsToEarn: fresh.points_to_earn, pointsRedeemed: fresh.points_redeemed, isGuest: !o.user_id,
    containsAgeRestricted: fresh.contains_age_restricted, idCheckStatus: fresh.id_check_status,
    payUrl: fresh.status === 'awaiting_payment' && pay?.status === 'open' ? pay.checkout_url : null,
    storePhone: s.store.phone, liveTracking: false,
  });
});

// ───────────── Test payment provider (development only) ─────────────
publicRoutes.get('/test-payments/:id', async (c) => {
  if (!env.allowTestPayments) throw notFound();
  const p = await one<any>(`SELECT p.provider_payment_id, p.status, p.amount_cents, o.number FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.provider_payment_id = $1 AND p.provider = 'test'`, [c.req.param('id')]);
  if (!p) throw notFound();
  return c.json(p);
});
publicRoutes.post('/test-payments/:id', async (c) => {
  if (!env.allowTestPayments) throw notFound();
  const b = await body(c, z.object({ outcome: z.enum(['paid', 'failed', 'canceled', 'expired']) }));
  const id = c.req.param('id');
  const p = await one<any>(`SELECT p.*, o.number FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.provider_payment_id = $1 AND p.provider = 'test'`, [id]);
  if (!p) throw notFound();
  if (p.status !== 'open') throw conflict('Deze testbetaling is al afgerond.');
  const event = await applyPaymentStatus(id, b.outcome, 'test', { outcome: b.outcome });
  return c.json({ ok: true, event, number: p.number });
});

// ───────────── Mollie webhook ─────────────
publicRoutes.post('/webhooks/mollie', async (c) => {
  const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
  const id = String(form['id'] ?? '');
  if (!/^tr_[A-Za-z0-9]+$/.test(id)) return c.text('ignored', 200);
  const known = await one(`SELECT 1 FROM payments WHERE provider_payment_id = $1`, [id]);
  if (!known) return c.text('unknown', 200); // don't reveal anything; Mollie only needs a 2xx
  await syncPayment(id);
  return c.text('ok', 200);
});

// ───────────── Support / contact ─────────────
const contactSchema = z.object({
  name: z.string().trim().min(2, 'Vul je naam in.').max(120), email: zEmail, phone: z.string().trim().max(30).default(''),
  orderNumber: z.string().trim().max(30).default(''),
  category: z.enum(['bestelling', 'bezorging', 'betaling', 'spaarpunten', 'account', 'algemeen']).default('algemeen'),
  subject: z.string().trim().min(3, 'Vul een onderwerp in.').max(150),
  message: z.string().trim().min(10, 'Je bericht is te kort.').max(4000),
});
publicRoutes.post('/contact', async (c) => {
  await rateLimit(`contact:${clientIp(c)}`, 5, 3600);
  const b = await body(c, contactSchema);
  const user = c.get('user');
  let customerId: string | null = null, orderId: string | null = null;
  if (user) customerId = (await one<any>(`SELECT id FROM customers WHERE user_id = $1`, [user.id]))?.id ?? null;
  if (b.orderNumber) {
    // Only link the order when the e-mail matches (prevents attaching messages to someone else's order).
    const o = await one<any>(`SELECT id, customer_id FROM orders WHERE number = $1 AND lower(contact_email) = lower($2)`, [b.orderNumber.toUpperCase(), b.email]);
    if (o) { orderId = o.id; customerId = customerId ?? o.customer_id; }
  }
  if (!customerId) customerId = (await one<any>(`SELECT id FROM customers WHERE lower(email) = lower($1) AND merged_into IS NULL ORDER BY (user_id IS NOT NULL) DESC LIMIT 1`, [b.email]))?.id ?? null;
  const t = (await one<any>(`INSERT INTO support_tickets (customer_id, order_id, name, email, phone, category, subject) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, number`,
    [customerId, orderId, b.name, b.email, b.phone, b.category, b.subject]))!;
  await q(`INSERT INTO support_messages (ticket_id, body) VALUES ($1,$2)`, [t.id, b.message]);
  if (customerId) await logEvent(pool, customerId, 'support', `Klantvraag #${t.number}: ${b.subject}`, { ticketId: t.id });
  await queueEmail({ templateKey: 'support_received', to: b.email, customerId, orderId, vars: { naam: b.name.split(' ')[0]!, ticketnummer: t.number, onderwerp: b.subject }, dedupeKey: `support_received:${t.id}` });
  return c.json({ ok: true, ticketNumber: t.number });
});

// ───────────── Unsubscribe (one click, no login) ─────────────
publicRoutes.post('/unsubscribe', async (c) => {
  const b = await body(c, z.object({ token: z.string().min(10).max(100) }));
  const cu = await one<any>(`UPDATE customers SET marketing_consent = false, marketing_consent_at = now(), marketing_consent_source = 'afmeldlink' WHERE unsubscribe_token = $1 RETURNING id`, [b.token]);
  if (!cu) throw notFound('Deze afmeldlink is ongeldig.');
  await logEvent(pool, cu.id, 'toestemming', 'Afgemeld voor marketingmails via afmeldlink');
  return c.json({ ok: true });
});
