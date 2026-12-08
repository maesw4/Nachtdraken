import { Hono } from 'hono';
import { z } from 'zod';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { one, q, tx, pool } from '../db.js';
import { env } from '../env.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit, body, requireAdmin, requireStaff, zEmail, zPassword, type Env } from '../lib/http.js';
import { amsterdamParts, euro, normalizePostcode, slugify } from '../lib/format.js';
import { hashPassword } from '../lib/security.js';
import { logEvent, segmentSql, segmentsFor } from '../services/crm.js';
import { emailProviderName, queueEmail, renderBody, wrapLayout } from '../services/email.js';
import { applyPoints } from '../services/loyalty.js';
import { cancelOrder, changeStatus, recordIdCheck, refundOrder, STATUS_LABELS } from '../services/orders.js';
import { activeProvider } from '../services/payments.js';
import { DEFAULT_SETTINGS, getSettings, saveSettingsSection, type Settings } from '../services/settings.js';
import { productDto } from './public.js';

export const adminRoutes = new Hono<Env>();

// Every admin route requires at least a staff role; destructive/config routes require admin.
adminRoutes.use('*', async (c, next) => { requireStaff(c); await next(); });

const zCents = z.number().int().min(0).max(10_000_000);
const zDateTime = z.string().datetime({ offset: true }).nullable().optional();

// ───────────── Dashboard ─────────────
adminRoutes.get('/dashboard', async (c) => {
  const days = Math.min(Math.max(Number(c.req.query('days')) || 30, 1), 365);
  const since = `now() - interval '${days} days'`;
  const paid = `o.payment_status IN ('paid','partially_refunded','refunded') AND o.status <> 'cancelled'`;
  const k = (await one<any>(`
    SELECT coalesce(sum(o.total_cents - coalesce(p.refunded_cents,0)),0)::bigint revenue,
           count(*)::int orders,
           coalesce(avg(o.total_cents),0)::int aov,
           count(DISTINCT o.customer_id)::int active_customers
      FROM orders o LEFT JOIN payments p ON p.order_id = o.id AND p.status = 'paid'
     WHERE ${paid} AND o.created_at > ${since}`))!;
  const { ymd } = amsterdamParts();
  const today = (await one<any>(`SELECT count(*)::int n, coalesce(sum(total_cents),0)::int rev FROM orders o WHERE ${paid}
                                   AND (o.created_at AT TIME ZONE 'Europe/Amsterdam')::date = $1::date`, [ymd]))!;
  const returning = (await one<any>(`SELECT count(*)::int n FROM customer_stats st WHERE st.order_count >= 2 AND st.last_order_at > ${since}`))!.n;
  const totalCustomers = (await one<any>(`SELECT count(*)::int n FROM customers WHERE merged_into IS NULL`))!.n;
  const series = await q(`SELECT to_char(d, 'YYYY-MM-DD') AS day,
        coalesce((SELECT sum(o.total_cents) FROM orders o WHERE ${paid} AND (o.created_at AT TIME ZONE 'Europe/Amsterdam')::date = d::date),0)::int AS revenue,
        coalesce((SELECT count(*) FROM orders o WHERE ${paid} AND (o.created_at AT TIME ZONE 'Europe/Amsterdam')::date = d::date),0)::int AS orders
      FROM generate_series(($1::date - ($2::int - 1)), $1::date, interval '1 day') d ORDER BY d`, [ymd, days]);
  const best = await q(`SELECT oi.name, sum(oi.qty)::int qty, sum(oi.line_total_cents)::int revenue FROM order_items oi JOIN orders o ON o.id = oi.order_id
                         WHERE ${paid} AND o.created_at > ${since} GROUP BY oi.name ORDER BY qty DESC LIMIT 8`);
  const recent = await q(`SELECT number, contact_name, total_cents, status, payment_status, created_at FROM orders ORDER BY created_at DESC LIMIT 8`);
  const byStatus = await q(`SELECT status, count(*)::int n FROM orders WHERE status IN ('new','preparing','ready','out_for_delivery') GROUP BY status`);
  const openTickets = (await one<any>(`SELECT count(*)::int n FROM support_tickets WHERE status <> 'gesloten'`))!.n;
  const lowStock = await q(`SELECT id, name, stock FROM products WHERE deleted_at IS NULL AND stock IS NOT NULL AND stock <= 5 ORDER BY stock LIMIT 8`);
  return c.json({
    days, revenueCents: k.revenue, orders: k.orders, aovCents: k.aov, activeCustomers: k.active_customers, returningCustomers: returning,
    totalCustomers, todayOrders: today.n, todayRevenueCents: today.rev, series, bestSellers: best,
    recent: recent.map((r: any) => ({ ...r, statusLabel: STATUS_LABELS[r.status] })), byStatus, openTickets, lowStock,
    integrations: { payments: activeProvider(), email: emailProviderName() },
  });
});

// ───────────── Categories ─────────────
const categorySchema = z.object({
  name: z.string().trim().min(2).max(80), slug: z.string().trim().max(80).optional(), description: z.string().max(500).default(''),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#EDEAE3'), imageUrl: z.string().max(500).nullable().default(null),
  restriction: z.enum(['alcohol', 'tobacco']).nullable().default(null), sort: z.number().int().default(0), active: z.boolean().default(true),
});
adminRoutes.get('/categories', async (c) => c.json({ categories: await q(`SELECT c.*, (SELECT count(*)::int FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL) AS product_count FROM categories c ORDER BY sort, name`) }));
adminRoutes.post('/categories', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, categorySchema);
  const slug = slugify(b.slug || b.name);
  if (await one(`SELECT 1 FROM categories WHERE slug = $1`, [slug])) throw conflict('Er bestaat al een categorie met deze naam/slug.');
  const r = await one(`INSERT INTO categories (slug, name, description, color, image_url, restriction, sort, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [slug, b.name, b.description, b.color, b.imageUrl, b.restriction, b.sort, b.active]);
  await audit(u.id, 'create', 'category', r.id, { name: b.name });
  return c.json(r);
});
adminRoutes.put('/categories/:id', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, categorySchema);
  const slug = slugify(b.slug || b.name);
  if (await one(`SELECT 1 FROM categories WHERE slug = $1 AND id <> $2`, [slug, c.req.param('id')])) throw conflict('Er bestaat al een categorie met deze slug.');
  const r = await one(`UPDATE categories SET slug=$2, name=$3, description=$4, color=$5, image_url=$6, restriction=$7, sort=$8, active=$9 WHERE id = $1 RETURNING *`,
    [c.req.param('id'), slug, b.name, b.description, b.color, b.imageUrl, b.restriction, b.sort, b.active]);
  if (!r) throw notFound();
  await audit(u.id, 'update', 'category', r.id, b);
  return c.json(r);
});
adminRoutes.delete('/categories/:id', async (c) => {
  const u = requireAdmin(c);
  const n = (await one<any>(`SELECT count(*)::int n FROM products WHERE category_id = $1 AND deleted_at IS NULL`, [c.req.param('id')]))!.n;
  if (n > 0) throw conflict(`Deze categorie bevat nog ${n} producten. Verplaats of verwijder die eerst.`);
  await q(`DELETE FROM categories WHERE id = $1`, [c.req.param('id')]);
  await audit(u.id, 'delete', 'category', c.req.param('id'));
  return c.json({ ok: true });
});

// ───────────── Products ─────────────
adminRoutes.get('/products', async (c) => {
  const s = await getSettings();
  const qs = c.req.query();
  const where = ['p.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (qs.q) { params.push(`%${qs.q}%`); where.push(`(p.name ILIKE $${params.length} OR p.slug ILIKE $${params.length})`); }
  if (qs.category) { params.push(qs.category); where.push(`p.category_id = $${params.length}`); }
  if (qs.filter === 'unavailable') where.push(`(NOT p.available OR (p.stock IS NOT NULL AND p.stock <= 0))`);
  if (qs.filter === 'promo') where.push(`p.promo_price_cents IS NOT NULL`);
  if (qs.filter === 'bundles') where.push(`p.is_bundle`);
  if (qs.filter === 'lowstock') where.push(`p.stock IS NOT NULL AND p.stock <= 5`);
  if (qs.filter === 'nophoto') where.push(`coalesce(p.image_url, '') = ''`);
  const rows = await q(`SELECT p.*, c.slug AS category_slug, c.name AS category_name, c.restriction, c.active AS category_active
                          FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE ${where.join(' AND ')} ORDER BY c.sort NULLS LAST, p.sort, p.name`, params);
  return c.json({ products: rows.map((r: any) => ({ ...productDto(r, s.legal.alcoholSalesEnabled), raw: {
    price_cents: r.price_cents, promo_price_cents: r.promo_price_cents, stock: r.stock, available: r.available, sort: r.sort } })) });
});

adminRoutes.get('/products/:id', async (c) => {
  const p = await one<any>(`SELECT * FROM products WHERE id = $1 AND deleted_at IS NULL`, [c.req.param('id')]);
  if (!p) throw notFound();
  const bundleItems = await q(`SELECT b.product_id, b.qty, pr.name FROM bundle_items b JOIN products pr ON pr.id = b.product_id WHERE b.bundle_id = $1`, [p.id]);
  const lowest30 = (await one<any>(`SELECT min(price_cents)::int m FROM price_history WHERE product_id = $1 AND created_at > now() - interval '30 days'`, [p.id]))?.m ?? null;
  const sold = (await one<any>(`SELECT coalesce(sum(oi.qty),0)::int n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = $1 AND o.payment_status = 'paid'`, [p.id]))!.n;
  return c.json({ product: p, bundleItems, lowestPrice30dCents: lowest30, sold });
});

const productSchema = z.object({
  name: z.string().trim().min(2, 'Vul een productnaam in.').max(120), slug: z.string().trim().max(80).optional(),
  description: z.string().max(4000).default(''), categoryId: z.string().uuid().nullable(),
  priceCents: zCents, promoPriceCents: zCents.nullable().default(null), promoStartsAt: zDateTime, promoEndsAt: zDateTime,
  depositCents: zCents.default(0), unitLabel: z.string().max(40).default(''), unitPriceLabel: z.string().max(40).default(''),
  points: z.number().int().min(0).max(100000).default(0), imageUrl: z.string().max(500).nullable().default(null),
  imageCredit: z.string().trim().max(300).default(''), imageLicense: z.string().trim().max(80).default(''),
  imageSourceUrl: z.union([z.literal(''), z.string().trim().url('Vul een geldige bron-URL in (https://…).').max(500).refine((u) => /^https?:\/\//.test(u), 'Alleen http(s)-links.')]).default(''),
  stock: z.number().int().min(0).max(1_000_000).nullable().default(null), available: z.boolean().default(true),
  ageRestricted: z.boolean().default(false), isBundle: z.boolean().default(false), featured: z.boolean().default(false),
  isNew: z.boolean().default(false), tags: z.array(z.string().max(40)).max(20).default([]), sort: z.number().int().default(0),
  bundleItems: z.array(z.object({ productId: z.string().uuid(), qty: z.number().int().min(1).max(99) })).default([]),
}).refine((p) => p.promoPriceCents == null || p.promoPriceCents < p.priceCents, { message: 'De actieprijs moet lager zijn dan de normale prijs.', path: ['promoPriceCents'] })
  .refine((p) => !p.promoStartsAt || !p.promoEndsAt || new Date(p.promoStartsAt) < new Date(p.promoEndsAt), { message: 'De einddatum van de actie moet na de startdatum liggen.', path: ['promoEndsAt'] });

async function saveProduct(id: string | null, b: z.infer<typeof productSchema>, userId: string) {
  let slug = slugify(b.slug || b.name);
  return tx(async (db) => {
    if (await one(`SELECT 1 FROM products WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2)`, [slug, id], db)) slug = `${slug}-${randomUUID().slice(0, 4)}`;
    if (b.categoryId) {
      const cat = await one<any>(`SELECT restriction FROM categories WHERE id = $1`, [b.categoryId], db);
      if (!cat) throw badRequest('Onbekende categorie.');
      if (cat.restriction === 'alcohol') b.ageRestricted = true; // alcohol is always 18+
    }
    const vals = [slug, b.name, b.description, b.categoryId, b.priceCents, b.promoPriceCents, b.promoStartsAt ?? null, b.promoEndsAt ?? null,
      b.depositCents, b.unitLabel, b.unitPriceLabel, b.points, b.imageUrl, b.stock, b.available, b.ageRestricted, b.isBundle, b.featured, b.isNew, b.tags, b.sort,
      b.imageCredit, b.imageSourceUrl, b.imageLicense];
    let row: any;
    if (id) {
      const prev = await one<any>(`SELECT price_cents FROM products WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id], db);
      if (!prev) throw notFound();
      row = await one(`UPDATE products SET slug=$2, name=$3, description=$4, category_id=$5, price_cents=$6, promo_price_cents=$7, promo_starts_at=$8, promo_ends_at=$9,
              deposit_cents=$10, unit_label=$11, unit_price_label=$12, points=$13, image_url=$14, stock=$15, available=$16, age_restricted=$17, is_bundle=$18,
              featured=$19, is_new=$20, tags=$21, sort=$22, image_credit=$23, image_source_url=$24, image_license=$25, updated_at=now() WHERE id = $1 RETURNING *`, [id, ...vals], db);
      if (prev.price_cents !== b.priceCents) await db.query(`INSERT INTO price_history (product_id, price_cents) VALUES ($1,$2)`, [id, b.priceCents]);
    } else {
      row = await one(`INSERT INTO products (slug, name, description, category_id, price_cents, promo_price_cents, promo_starts_at, promo_ends_at, deposit_cents,
              unit_label, unit_price_label, points, image_url, stock, available, age_restricted, is_bundle, featured, is_new, tags, sort,
              image_credit, image_source_url, image_license)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`, vals, db);
      await db.query(`INSERT INTO price_history (product_id, price_cents) VALUES ($1,$2)`, [row.id, b.priceCents]);
    }
    await db.query(`DELETE FROM bundle_items WHERE bundle_id = $1`, [row.id]);
    if (b.isBundle) for (const bi of b.bundleItems) {
      if (bi.productId === row.id) throw badRequest('Een bundel kan zichzelf niet bevatten.');
      await db.query(`INSERT INTO bundle_items (bundle_id, product_id, qty) VALUES ($1,$2,$3)`, [row.id, bi.productId, bi.qty]);
    }
    await db.query(`INSERT INTO audit_log (user_id, action, entity, entity_id, data) VALUES ($1,$2,'product',$3,$4)`,
      [userId, id ? 'update' : 'create', row.id, JSON.stringify({ name: b.name, priceCents: b.priceCents, promoPriceCents: b.promoPriceCents, points: b.points })]);
    return row;
  });
}
adminRoutes.post('/products', async (c) => {
  const u = requireStaff(c);
  return c.json(await saveProduct(null, await body(c, productSchema), u.id));
});
adminRoutes.put('/products/:id', async (c) => {
  const u = requireStaff(c);
  return c.json(await saveProduct(c.req.param('id'), await body(c, productSchema), u.id));
});
// Quick inline updates from the product list (price, stock, availability)
adminRoutes.patch('/products/:id', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ available: z.boolean().optional(), stock: z.number().int().min(0).nullable().optional(), priceCents: zCents.optional() }));
  const r = await tx(async (db) => {
    const prev = await one<any>(`SELECT * FROM products WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [c.req.param('id')], db);
    if (!prev) throw notFound();
    if (b.priceCents !== undefined && prev.promo_price_cents != null && prev.promo_price_cents >= b.priceCents) throw badRequest('De nieuwe prijs moet hoger zijn dan de actieprijs.');
    const row = await one(`UPDATE products SET available = coalesce($2, available), stock = CASE WHEN $3::boolean THEN $4::int ELSE stock END,
                                 price_cents = coalesce($5, price_cents), updated_at = now() WHERE id = $1 RETURNING *`,
      [prev.id, b.available ?? null, b.stock !== undefined, b.stock ?? null, b.priceCents ?? null], db);
    if (b.priceCents !== undefined && b.priceCents !== prev.price_cents) await db.query(`INSERT INTO price_history (product_id, price_cents) VALUES ($1,$2)`, [prev.id, b.priceCents]);
    return row;
  });
  await audit(u.id, 'update', 'product', c.req.param('id'), b);
  return c.json(r);
});
adminRoutes.delete('/products/:id', async (c) => {
  const u = requireAdmin(c);
  // Soft delete: order history keeps referring to the product.
  const r = await one(`UPDATE products SET deleted_at = now(), available = false, slug = slug || '-verwijderd-' || substr(md5(random()::text),1,6) WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [c.req.param('id')]);
  if (!r) throw notFound();
  await q(`DELETE FROM cart_items WHERE product_id = $1`, [c.req.param('id')]);
  await audit(u.id, 'delete', 'product', c.req.param('id'));
  return c.json({ ok: true });
});

// ───────────── Image upload ─────────────
adminRoutes.post('/uploads', async (c) => {
  requireStaff(c);
  const form = await c.req.parseBody();
  const file = form['file'];
  const kind = String(form['kind'] ?? 'products').replace(/[^a-z]/g, '') || 'products';
  if (!(file instanceof File)) throw badRequest('Kies een afbeelding.');
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(file.type)) throw badRequest('Alleen JPG, PNG, WebP of AVIF-afbeeldingen zijn toegestaan.');
  if (file.size > 10 * 1024 * 1024) throw badRequest('De afbeelding mag maximaal 10 MB zijn.');
  const input = Buffer.from(await file.arrayBuffer());
  let out: Buffer;
  let meta: { width: number; height: number; hasAlpha: boolean };
  try {
    const size = kind === 'banners' ? { width: 1600, height: 900 } : { width: 900, height: 900 };
    let img = await sharp(input).rotate().toBuffer();
    // Product photos: cut away uniform borders (white studio background, transparent padding) so every packshot
    // fills the same square tile. Alpha is kept, so cut-out PNG/WebP photos stay transparent.
    if (kind === 'products') {
      try { img = await sharp(img).trim({ threshold: 12 }).toBuffer(); } catch { /* fully uniform image: leave as is */ }
    }
    const res = await sharp(img).resize({ ...size, fit: 'inside', withoutEnlargement: true }).webp({ quality: 86, alphaQuality: 90 }).toBuffer({ resolveWithObject: true });
    out = res.data;
    meta = { width: res.info.width, height: res.info.height, hasAlpha: res.info.channels === 4 };
  } catch {
    throw badRequest('Dit bestand kon niet als afbeelding worden gelezen.');
  }
  const dir = path.join(env.uploadDir, kind);
  await mkdir(dir, { recursive: true });
  const name = `${randomUUID()}.webp`;
  await writeFile(path.join(dir, name), out);
  return c.json({ url: `/uploads/${kind}/${name}`, ...meta });
});

// ───────────── Orders ─────────────
adminRoutes.get('/orders', async (c) => {
  const qs = c.req.query();
  const where: string[] = ['true'];
  const params: unknown[] = [];
  if (qs.status) { params.push(qs.status.split(',')); where.push(`o.status = ANY($${params.length})`); }
  if (qs.q) { params.push(`%${qs.q}%`); const i = params.length; where.push(`(o.number ILIKE $${i} OR o.contact_name ILIKE $${i} OR o.contact_email ILIKE $${i} OR o.postcode ILIKE $${i} OR o.street ILIKE $${i})`); }
  if (qs.from) { params.push(qs.from); where.push(`o.created_at >= $${params.length}::date`); }
  if (qs.to) { params.push(qs.to); where.push(`o.created_at < $${params.length}::date + 1`); }
  if (qs.customer) { params.push(qs.customer); where.push(`o.customer_id = $${params.length}`); }
  const limit = Math.min(Number(qs.limit) || 50, 200), offset = Math.max(0, Number(qs.offset) || 0);
  const rows = await q<any>(`SELECT o.id, o.number, o.status, o.payment_status, o.payment_method, o.contact_name, o.contact_phone, o.street, o.house_number, o.addition,
                               o.postcode, o.city, o.total_cents, o.created_at, o.estimated_delivery_at, o.contains_age_restricted, o.id_check_status, o.instructions,
                               (SELECT count(*)::int FROM order_items i WHERE i.order_id = o.id) item_count,
                               (cu.user_id IS NOT NULL) registered
                          FROM orders o JOIN customers cu ON cu.id = o.customer_id
                         WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT ${limit} OFFSET ${offset}`, params);
  const total = (await one<any>(`SELECT count(*)::int n FROM orders o WHERE ${where.join(' AND ')}`, params))!.n;
  return c.json({ orders: rows.map((r) => ({ ...r, statusLabel: STATUS_LABELS[r.status] })), total });
});

adminRoutes.get('/orders/:id', async (c) => {
  const o = await one<any>(`SELECT o.*, z.name AS zone_name, cu.user_id, cu.points_balance, u.name AS id_checked_by_name
                              FROM orders o JOIN customers cu ON cu.id = o.customer_id LEFT JOIN delivery_zones z ON z.id = o.zone_id
                              LEFT JOIN users u ON u.id = o.id_checked_by
                             WHERE ${/^[0-9a-f-]{36}$/i.test(c.req.param('id')) ? 'o.id = $1::uuid' : 'o.number = $1'}`, [c.req.param('id')]);
  if (!o) throw notFound('Bestelling niet gevonden.');
  const [items, history, notes, payments, emails, code, reward, tickets] = await Promise.all([
    q(`SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`, [o.id]),
    q(`SELECT h.*, u.name AS user_name FROM order_status_history h LEFT JOIN users u ON u.id = h.user_id WHERE order_id = $1 ORDER BY created_at`, [o.id]),
    q(`SELECT n.*, u.name AS author_name FROM order_notes n LEFT JOIN users u ON u.id = n.author_id WHERE order_id = $1 ORDER BY created_at DESC`, [o.id]),
    q(`SELECT provider, provider_payment_id, status, method, amount_cents, refunded_cents, created_at, updated_at FROM payments WHERE order_id = $1 ORDER BY created_at`, [o.id]),
    q(`SELECT id, template_key, subject, status, created_at, sent_at, error FROM email_messages WHERE order_id = $1 ORDER BY created_at`, [o.id]),
    o.discount_code_id ? one(`SELECT code, kind, value FROM discount_codes WHERE id = $1`, [o.discount_code_id]) : null,
    o.reward_id ? one(`SELECT name, points_cost FROM loyalty_rewards WHERE id = $1`, [o.reward_id]) : null,
    q(`SELECT id, number, subject, status, created_at FROM support_tickets WHERE order_id = $1`, [o.id]),
  ]);
  delete o.access_token_hash;
  return c.json({ order: { ...o, statusLabel: STATUS_LABELS[o.status], registered: !!o.user_id }, items, history: history.map((h: any) => ({ ...h, label: STATUS_LABELS[h.status] ?? h.status })), notes, payments, emails, code, reward, tickets });
});

adminRoutes.post('/orders/:id/status', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ status: z.string(), note: z.string().max(500).default('') }));
  const r = await changeStatus(c.req.param('id'), b.status, u.id, b.note);
  return c.json({ ok: true, pointsEarned: r.earned });
});
adminRoutes.post('/orders/:id/id-check', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ result: z.enum(['gecontroleerd', 'geweigerd']) }));
  return c.json(await recordIdCheck(c.req.param('id'), b.result, u.id));
});
adminRoutes.post('/orders/:id/cancel', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ reason: z.string().trim().min(3, 'Geef een reden op.').max(500) }));
  const r = await cancelOrder(c.req.param('id'), b.reason, u.id);
  await audit(u.id, 'cancel', 'order', c.req.param('id'), { reason: b.reason, refunded: r.refunded });
  return c.json({ ok: true, refunded: r.refunded });
});
adminRoutes.post('/orders/:id/refund', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ amountCents: z.number().int().min(1), reason: z.string().trim().min(3, 'Geef een reden op.').max(500) }));
  const r = await refundOrder(c.req.param('id'), b.amountCents, b.reason, u.id);
  await audit(u.id, 'refund', 'order', c.req.param('id'), b);
  return c.json(r);
});
adminRoutes.post('/orders/:id/notes', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ body: z.string().trim().min(1).max(2000) }));
  const o = await one<any>(`SELECT id, customer_id, number FROM orders WHERE id = $1`, [c.req.param('id')]);
  if (!o) throw notFound();
  await q(`INSERT INTO order_notes (order_id, author_id, body) VALUES ($1,$2,$3)`, [o.id, u.id, b.body]);
  return c.json({ ok: true });
});

// ───────────── Customers / CRM ─────────────
adminRoutes.get('/customers', async (c) => {
  const s = await getSettings();
  const qs = c.req.query();
  const where = ['c.merged_into IS NULL'];
  const params: unknown[] = [];
  if (qs.q) { params.push(`%${qs.q}%`); const i = params.length; where.push(`(c.name ILIKE $${i} OR c.email ILIKE $${i} OR c.phone ILIKE $${i})`); }
  if (qs.type === 'registered') where.push('c.user_id IS NOT NULL');
  if (qs.type === 'guest') where.push('c.user_id IS NULL');
  if (qs.segment) { const sql = segmentSql(qs.segment, s); if (sql) where.push(sql); }
  const sorts: Record<string, string> = {
    recent: 'st.last_order_at DESC NULLS LAST', spent: 'st.total_spent_cents DESC', orders: 'st.order_count DESC',
    points: 'c.points_balance DESC', created: 'c.created_at DESC', name: 'c.name',
  };
  const limit = Math.min(Number(qs.limit) || 50, 500), offset = Math.max(0, Number(qs.offset) || 0);
  const rows = await q<any>(`SELECT c.id, c.name, c.email, c.phone, c.points_balance, c.status, c.marketing_consent, c.created_at, (c.user_id IS NOT NULL) registered, c.email_verified,
                               st.order_count, st.total_spent_cents, st.last_order_at, st.first_order_at
                          FROM customers c JOIN customer_stats st ON st.customer_id = c.id
                         WHERE ${where.join(' AND ')} ORDER BY ${sorts[qs.sort ?? 'recent'] ?? sorts.recent} LIMIT ${limit} OFFSET ${offset}`, params);
  const total = (await one<any>(`SELECT count(*)::int n FROM customers c JOIN customer_stats st ON st.customer_id = c.id WHERE ${where.join(' AND ')}`, params))!.n;
  const segCounts: Record<string, number> = {};
  for (const seg of ['nieuw', 'terugkerend', 'vip', 'inactief', 'grote_besteder', 'geen_bestelling']) {
    segCounts[seg] = (await one<any>(`SELECT count(*)::int n FROM customers c JOIN customer_stats st ON st.customer_id = c.id WHERE c.merged_into IS NULL AND ${segmentSql(seg, s)}`))!.n;
  }
  return c.json({
    customers: rows.map((r) => ({ ...r, aovCents: r.order_count ? Math.round(r.total_spent_cents / r.order_count) : 0, segments: segmentsFor(r, s) })),
    total, segmentCounts: segCounts,
  });
});

adminRoutes.get('/customers/:id', async (c) => {
  const s = await getSettings();
  const cu = await one<any>(`SELECT c.*, st.order_count, st.total_spent_cents, st.last_order_at, st.first_order_at, u.email_verified_at, u.role
                               FROM customers c JOIN customer_stats st ON st.customer_id = c.id LEFT JOIN users u ON u.id = c.user_id WHERE c.id = $1`, [c.req.param('id')]);
  if (!cu) throw notFound('Klant niet gevonden.');
  const [orders, points, notes, events, tickets, emails, addresses, possibleGuests] = await Promise.all([
    q(`SELECT id, number, status, payment_status, total_cents, created_at FROM orders WHERE customer_id = $1 ORDER BY created_at DESC`, [cu.id]),
    q(`SELECT t.*, o.number AS order_number FROM points_transactions t LEFT JOIN orders o ON o.id = t.order_id WHERE t.customer_id = $1 ORDER BY t.created_at DESC, t.id DESC`, [cu.id]),
    q(`SELECT n.*, u.name AS author_name FROM customer_notes n LEFT JOIN users u ON u.id = n.author_id WHERE customer_id = $1 ORDER BY created_at DESC`, [cu.id]),
    q(`SELECT * FROM customer_events WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 100`, [cu.id]),
    q(`SELECT id, number, subject, status, created_at FROM support_tickets WHERE customer_id = $1 ORDER BY created_at DESC`, [cu.id]),
    q(`SELECT id, template_key, subject, status, created_at FROM email_messages WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 50`, [cu.id]),
    q(`SELECT * FROM addresses WHERE customer_id = $1`, [cu.id]),
    // Guest profiles with the same e-mail stay separate until the account holder verifies the address.
    cu.user_id ? q(`SELECT id, created_at FROM customers WHERE user_id IS NULL AND merged_into IS NULL AND lower(email) = lower($1)`, [cu.email]) : Promise.resolve([]),
  ]);
  return c.json({
    customer: { ...cu, registered: !!cu.user_id, aovCents: cu.order_count ? Math.round(cu.total_spent_cents / cu.order_count) : 0, segments: segmentsFor(cu, s) },
    orders: orders.map((o: any) => ({ ...o, statusLabel: STATUS_LABELS[o.status] })), points, notes, events, tickets, emails, addresses, unverifiedGuestProfiles: possibleGuests,
  });
});
adminRoutes.post('/customers/:id/notes', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ body: z.string().trim().min(1).max(2000) }));
  await q(`INSERT INTO customer_notes (customer_id, author_id, body) VALUES ($1,$2,$3)`, [c.req.param('id'), u.id, b.body]);
  return c.json({ ok: true });
});
adminRoutes.patch('/customers/:id', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ status: z.enum(['actief', 'geblokkeerd']).optional(), revokeMarketing: z.boolean().optional() }));
  const id = c.req.param('id');
  if (b.status) await q(`UPDATE customers SET status = $2, updated_at = now() WHERE id = $1`, [id, b.status]);
  // Staff may only withdraw consent (e.g. on request by phone), never grant it on behalf of a customer.
  if (b.revokeMarketing) {
    await q(`UPDATE customers SET marketing_consent = false, marketing_consent_at = now(), marketing_consent_source = 'medewerker' WHERE id = $1`, [id]);
    await logEvent(pool, id, 'toestemming', 'Marketingtoestemming ingetrokken door medewerker');
  }
  await audit(u.id, 'update', 'customer', id, b);
  return c.json({ ok: true });
});
adminRoutes.post('/customers/:id/points', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ points: z.number().int().min(-100000).max(100000).refine((x) => x !== 0, 'Vul een aantal punten in.'), description: z.string().trim().min(3, 'Geef een omschrijving.').max(200) }));
  await tx(async (db) => {
    await applyPoints(db, { customerId: c.req.param('id'), type: 'adjustment', points: b.points, description: b.description, key: `adjust:${randomUUID()}`, createdBy: u.id });
  });
  await audit(u.id, 'points_adjustment', 'customer', c.req.param('id'), b);
  return c.json({ ok: true });
});

// ───────────── Simple CRUD resources ─────────────
function crud<S extends z.ZodTypeAny>(name: string, table: string, schema: S, cols: Record<string, string>, orderBy: string, adminOnly = true) {
  const keys = Object.keys(cols);
  adminRoutes.get(`/${name}`, async (c) => c.json({ items: await q(`SELECT * FROM ${table} ORDER BY ${orderBy}`) }));
  adminRoutes.post(`/${name}`, async (c) => {
    const u = adminOnly ? requireAdmin(c) : requireStaff(c);
    const b: any = await body(c, schema);
    const r = await one(`INSERT INTO ${table} (${keys.map((k) => cols[k]).join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, keys.map((k) => b[k] ?? null));
    await audit(u.id, 'create', name, r.id ?? r.pc4, b);
    return c.json(r);
  });
  adminRoutes.put(`/${name}/:id`, async (c) => {
    const u = adminOnly ? requireAdmin(c) : requireStaff(c);
    const b: any = await body(c, schema);
    const pk = table === 'postcode_rules' ? 'pc4' : 'id';
    const r = await one(`UPDATE ${table} SET ${keys.map((k, i) => `${cols[k]} = $${i + 2}`).join(', ')} WHERE ${pk} = $1 RETURNING *`, [c.req.param('id'), ...keys.map((k) => b[k] ?? null)]);
    if (!r) throw notFound();
    await audit(u.id, 'update', name, c.req.param('id'), b);
    return c.json(r);
  });
  adminRoutes.delete(`/${name}/:id`, async (c) => {
    const u = adminOnly ? requireAdmin(c) : requireStaff(c);
    const pk = table === 'postcode_rules' ? 'pc4' : 'id';
    await q(`DELETE FROM ${table} WHERE ${pk} = $1`, [c.req.param('id')]);
    await audit(u.id, 'delete', name, c.req.param('id'));
    return c.json({ ok: true });
  });
}

crud('discount-codes', 'discount_codes', z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,30}$/, 'Gebruik 3–30 letters, cijfers, - of _.'), description: z.string().max(200).default(''),
  kind: z.enum(['percent', 'fixed', 'free_delivery']), value: z.number().int().min(0).max(1_000_000).default(0),
  minOrderCents: zCents.default(0), startsAt: zDateTime, endsAt: zDateTime, maxUses: z.number().int().min(1).nullable().default(null),
  maxUsesPerCustomer: z.number().int().min(1).nullable().default(null), firstOrderOnly: z.boolean().default(false), active: z.boolean().default(true),
}).refine((d) => d.kind !== 'percent' || (d.value > 0 && d.value <= 100), { message: 'Een percentage ligt tussen 1 en 100.', path: ['value'] }),
{ code: 'code', description: 'description', kind: 'kind', value: 'value', minOrderCents: 'min_order_cents', startsAt: 'starts_at', endsAt: 'ends_at',
  maxUses: 'max_uses', maxUsesPerCustomer: 'max_uses_per_customer', firstOrderOnly: 'first_order_only', active: 'active' }, 'created_at DESC');

crud('rewards', 'loyalty_rewards', z.object({
  name: z.string().trim().min(2).max(80), pointsCost: z.number().int().min(1).max(1_000_000), discountCents: z.number().int().min(1).max(100_000),
  active: z.boolean().default(true), sort: z.number().int().default(0),
}), { name: 'name', pointsCost: 'points_cost', discountCents: 'discount_cents', active: 'active', sort: 'sort' }, 'points_cost');

crud('zones', 'delivery_zones', z.object({
  name: z.string().trim().min(2).max(80), maxDistanceM: z.number().int().min(100).max(100_000), feeCents: zCents, minOrderCents: zCents,
  etaMinutes: z.number().int().min(5).max(240), active: z.boolean().default(true),
}), { name: 'name', maxDistanceM: 'max_distance_m', feeCents: 'fee_cents', minOrderCents: 'min_order_cents', etaMinutes: 'eta_minutes', active: 'active' }, 'max_distance_m');

crud('postcode-rules', 'postcode_rules', z.object({
  pc4: z.string().regex(/^[1-9][0-9]{3}$/, 'Vul de 4 cijfers van een postcode in.'), rule: z.enum(['allow', 'deny']), note: z.string().max(200).default(''),
}), { pc4: 'pc4', rule: 'rule', note: 'note' }, 'pc4');

crud('banners', 'banners', z.object({
  title: z.string().trim().min(2).max(120), subtitle: z.string().max(300).default(''), ctaLabel: z.string().max(40).default(''),
  ctaHref: z.string().max(300).regex(/^\/[^\s]*$|^https:\/\//, 'Gebruik een link die begint met / of https://').default('/winkel'),
  imageUrl: z.string().max(500).nullable().default(null), theme: z.enum(['nacht', 'vuur', 'gloed', 'maan']).default('nacht'),
  active: z.boolean().default(true), sort: z.number().int().default(0), startsAt: zDateTime, endsAt: zDateTime,
}), { title: 'title', subtitle: 'subtitle', ctaLabel: 'cta_label', ctaHref: 'cta_href', imageUrl: 'image_url', theme: 'theme', active: 'active', sort: 'sort', startsAt: 'starts_at', endsAt: 'ends_at' }, 'sort', false);

crud('faqs', 'faqs', z.object({
  question: z.string().trim().min(3).max(300), answer: z.string().trim().min(3).max(3000), sort: z.number().int().default(0), active: z.boolean().default(true),
}), { question: 'question', answer: 'answer', sort: 'sort', active: 'active' }, 'sort', false);

crud('reviews', 'reviews', z.object({
  author: z.string().trim().min(1).max(80), city: z.string().max(80).default(''), rating: z.number().int().min(1).max(5),
  body: z.string().trim().min(3).max(1000), approved: z.boolean().default(false),
}), { author: 'author', city: 'city', rating: 'rating', body: 'body', approved: 'approved' }, 'created_at DESC', false);

adminRoutes.get('/discount-codes-usage', async (c) => c.json({ usage: await q(`SELECT code_id, count(*) FILTER (WHERE NOT released)::int used FROM discount_redemptions GROUP BY code_id`) }));

// ───────────── Settings ─────────────
adminRoutes.get('/settings', async (c) => c.json({ settings: await getSettings(), defaults: DEFAULT_SETTINGS }));

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Gebruik het formaat UU:MM.');
const settingSchemas: { [K in keyof Settings]: z.ZodType<Settings[K]> } = {
  store: z.object({ name: z.string().min(1).max(80), tagline: z.string().max(120), phone: z.string().max(30), whatsapp: z.string().max(30).regex(/^$|^\+?\d{8,15}$/, 'WhatsApp-nummer alleen cijfers, bv. 31612345678'),
    email: z.string().email('Vul een geldig e-mailadres in.'), street: z.string().max(120), postcode: z.string().max(10), city: z.string().max(80), kvk: z.string().max(20), btw: z.string().max(20) }),
  hours: z.object({ days: z.array(z.object({ day: z.number().int().min(0).max(6), open: hhmm, close: hhmm, closed: z.boolean() })).length(7), lastOrderMinutesBeforeClose: z.number().int().min(0).max(120) }),
  delivery: z.object({ originLat: z.number().min(50.5).max(53.8), originLng: z.number().min(3.2).max(7.3), freeDeliveryFromCents: zCents, outOfAreaMessage: z.string().max(300) }),
  loyalty: z.object({ enabled: z.boolean(), welcomePoints: z.number().int().min(0).max(10000), rewardReminderEnabled: z.boolean() }),
  crm: z.object({ vipSpentCents: zCents, vipOrders: z.number().int().min(1), inactiveDays: z.number().int().min(1), newDays: z.number().int().min(1), highSpendAovCents: zCents }),
  homepage: z.object({ heroTitle: z.string().min(3).max(120), heroSubtitle: z.string().max(300), featuredProductIds: z.array(z.string().uuid()).max(24),
    showDeals: z.boolean(), showBundles: z.boolean(), showNew: z.boolean(), showReviews: z.boolean(), announcement: z.string().max(200) }),
  legal: z.object({ alcoholSalesEnabled: z.boolean(), alcoholLicence: z.string().max(120) })
    .refine((l) => !l.alcoholSalesEnabled || l.alcoholLicence.trim().length >= 3, { message: 'Vul je vergunning-/registratienummer in voordat je alcoholverkoop aanzet.', path: ['alcoholLicence'] }),
  automations: z.object({ abandonedCartHours: z.number().int().min(1).max(72), reactivationDays: z.number().int().min(7).max(365), birthdayEnabled: z.boolean() }),
};
adminRoutes.put('/settings/:section', async (c) => {
  const u = requireAdmin(c);
  const section = c.req.param('section') as keyof Settings;
  const schema = settingSchemas[section];
  if (!schema) throw notFound();
  const b = await body(c, schema);
  await saveSettingsSection(section, b);
  await audit(u.id, 'update', 'settings', section, b as object);
  return c.json({ settings: await getSettings() });
});

// Geocode the shop address to set the delivery origin
adminRoutes.post('/settings/geocode-origin', async (c) => {
  requireAdmin(c);
  const b = await body(c, z.object({ postcode: z.string(), houseNumber: z.string(), addition: z.string().default('') }));
  const { lookupAddress } = await import('../services/delivery.js');
  if (!normalizePostcode(b.postcode)) throw badRequest('Ongeldige postcode.');
  const a = await lookupAddress(b.postcode, b.houseNumber, b.addition);
  if (!a) throw badRequest('Adres niet gevonden.');
  return c.json(a);
});

// ───────────── E-mail ─────────────
adminRoutes.get('/email/templates', async (c) => c.json({ templates: await q(`SELECT * FROM email_templates ORDER BY is_marketing, name`), provider: emailProviderName() }));
adminRoutes.put('/email/templates/:key', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ subject: z.string().trim().min(2).max(200), body: z.string().trim().min(5).max(10000), enabled: z.boolean(), config: z.record(z.string(), z.any()).default({}) }));
  const r = await one(`UPDATE email_templates SET subject = $2, body = $3, enabled = $4, config = $5, updated_at = now() WHERE key = $1 RETURNING *`,
    [c.req.param('key'), b.subject, b.body, b.enabled, JSON.stringify(b.config)]);
  if (!r) throw notFound();
  await audit(u.id, 'update', 'email_template', c.req.param('key'), { enabled: b.enabled });
  return c.json(r);
});
adminRoutes.post('/email/templates/:key/preview', async (c) => {
  const b = await body(c, z.object({ subject: z.string(), body: z.string() }));
  const sample = { naam: 'Sanne', bestelnummer: 'ND2612-1042', totaal: euro(2495), adres: 'Damstraat 12, Amsterdam', status: 'Onderweg', verwachte_tijd: '23:45',
    volg_url: `${env.publicUrl}/account`, punten: 40, saldo: 140, beloning: '€ 5 korting', account_url: `${env.publicUrl}/account/punten`, producten: '2× Cola 330 ml, 1× Chips paprika',
    mandje_url: `${env.publicUrl}/mandje`, winkel_url: `${env.publicUrl}/winkel`, code: 'NACHT10', ticketnummer: 512, onderwerp: 'Vraag over bestelling', id_melding: '', extra: '',
    verifieer_url: '#', reset_url: '#', winkel: 'Nachtdraken', telefoon: '', site_url: env.publicUrl, bericht: 'Voorbeeldbericht' };
  const { html } = renderBody(b.body, sample, { producten_tabel: '<div style="padding:12px;background:#f5f5f5;border-radius:8px;margin-bottom:16px">[productoverzicht]</div>' });
  return c.json({ subject: b.subject.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String((sample as any)[k] ?? '')), html: await wrapLayout(html, { unsubscribeUrl: '#' }) });
});
adminRoutes.post('/email/templates/:key/test', async (c) => {
  const u = requireAdmin(c);
  const t = await one<any>(`SELECT key FROM email_templates WHERE key = $1`, [c.req.param('key')]);
  if (!t) throw notFound();
  await queueEmail({ templateKey: t.key, to: u.email, vars: { naam: u.name.split(' ')[0] || 'test', bestelnummer: 'TEST-0000', totaal: euro(1234) }, rawVars: { producten_tabel: '' }, force: true });
  return c.json({ ok: true, to: u.email });
});
adminRoutes.get('/email/messages', async (c) => {
  const qs = c.req.query();
  const params: unknown[] = [];
  const where = ['true'];
  if (qs.status) { params.push(qs.status); where.push(`m.status = $${params.length}`); }
  if (qs.template) { params.push(qs.template); where.push(`m.template_key = $${params.length}`); }
  if (qs.q) { params.push(`%${qs.q}%`); where.push(`(m.to_email ILIKE $${params.length} OR m.subject ILIKE $${params.length})`); }
  const rows = await q(`SELECT m.id, m.template_key, m.to_email, m.subject, m.status, m.error, m.attempts, m.created_at, m.sent_at, m.customer_id, o.number AS order_number
                          FROM email_messages m LEFT JOIN orders o ON o.id = m.order_id WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT 200`, params);
  const counts = await q(`SELECT status, count(*)::int n FROM email_messages WHERE created_at > now() - interval '30 days' GROUP BY status`);
  return c.json({ messages: rows, counts, provider: emailProviderName() });
});
adminRoutes.get('/email/messages/:id', async (c) => {
  const m = await one(`SELECT * FROM email_messages WHERE id = $1`, [c.req.param('id')]);
  if (!m) throw notFound();
  return c.json(m);
});
adminRoutes.post('/email/messages/:id/retry', async (c) => {
  requireAdmin(c);
  await q(`UPDATE email_messages SET status = 'queued', send_after = now(), attempts = 0 WHERE id = $1 AND status = 'failed'`, [c.req.param('id')]);
  return c.json({ ok: true });
});
// Promotion campaign to a segment — only customers with marketing consent receive it.
adminRoutes.post('/email/campaign', async (c) => {
  const u = requireAdmin(c);
  const s = await getSettings();
  const b = await body(c, z.object({ segment: z.string().default('alle'), subject: z.string().trim().min(3).max(200), message: z.string().trim().min(10).max(5000),
    ctaLabel: z.string().max(40).default('Bekijk de aanbiedingen'), ctaUrl: z.string().max(300).default('/aanbiedingen'), dryRun: z.boolean().default(false) }));
  const seg = b.segment === 'alle' ? 'true' : segmentSql(b.segment, s);
  if (!seg) throw badRequest('Onbekend segment.');
  const recipients = await q<any>(`SELECT c.id, c.email, c.name FROM customers c JOIN customer_stats st ON st.customer_id = c.id
                                    WHERE c.merged_into IS NULL AND c.marketing_consent AND c.status = 'actief' AND ${seg}`);
  if (b.dryRun) return c.json({ recipients: recipients.length });
  const campaignId = randomUUID();
  await one(`UPDATE email_templates SET subject = $1, body = $2, updated_at = now() WHERE key = 'promotion' RETURNING key`,
    [b.subject, `Hoi {{naam}},\n\n${b.message}\n\n[[${b.ctaLabel}|${b.ctaUrl.startsWith('http') ? b.ctaUrl : env.publicUrl + b.ctaUrl}]]`]);
  for (const r of recipients) {
    await queueEmail({ templateKey: 'promotion', to: r.email, customerId: r.id, vars: { naam: (r.name || '').split(' ')[0] || 'daar' }, dedupeKey: `campaign:${campaignId}:${r.id}`, force: true });
  }
  await audit(u.id, 'campaign', 'email', campaignId, { segment: b.segment, recipients: recipients.length, subject: b.subject });
  return c.json({ recipients: recipients.length });
});

// ───────────── Support ─────────────
adminRoutes.get('/support', async (c) => {
  const st = c.req.query('status');
  const rows = await q(`SELECT t.*, o.number AS order_number, (SELECT count(*)::int FROM support_messages m WHERE m.ticket_id = t.id) AS message_count,
                               (SELECT body FROM support_messages m WHERE m.ticket_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_message
                          FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id
                         WHERE ($1::text IS NULL OR t.status = $1) ORDER BY (t.status = 'gesloten'), t.updated_at DESC LIMIT 200`, [st || null]);
  return c.json({ tickets: rows });
});
adminRoutes.get('/support/:id', async (c) => {
  const t = await one<any>(`SELECT t.*, o.number AS order_number, o.id AS order_id FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = $1`, [c.req.param('id')]);
  if (!t) throw notFound();
  const messages = await q(`SELECT m.*, u.name AS staff_name FROM support_messages m LEFT JOIN users u ON u.id = m.user_id WHERE ticket_id = $1 ORDER BY created_at`, [t.id]);
  return c.json({ ticket: t, messages });
});
adminRoutes.post('/support/:id/reply', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ body: z.string().trim().min(2).max(5000), close: z.boolean().default(false) }));
  const t = await one<any>(`SELECT * FROM support_tickets WHERE id = $1`, [c.req.param('id')]);
  if (!t) throw notFound();
  await q(`INSERT INTO support_messages (ticket_id, from_staff, user_id, body) VALUES ($1,true,$2,$3)`, [t.id, u.id, b.body]);
  await q(`UPDATE support_tickets SET status = $2, updated_at = now() WHERE id = $1`, [t.id, b.close ? 'gesloten' : 'in_behandeling']);
  await queueEmail({ templateKey: 'support_reply', to: t.email, customerId: t.customer_id, orderId: t.order_id,
    vars: { naam: t.name.split(' ')[0], ticketnummer: t.number, onderwerp: t.subject, bericht: b.body }, force: true });
  if (t.customer_id) await logEvent(pool, t.customer_id, 'support', `Antwoord verstuurd op klantvraag #${t.number}`, { ticketId: t.id });
  return c.json({ ok: true });
});
adminRoutes.patch('/support/:id', async (c) => {
  requireStaff(c);
  const b = await body(c, z.object({ status: z.enum(['open', 'in_behandeling', 'gesloten']) }));
  await q(`UPDATE support_tickets SET status = $2, updated_at = now() WHERE id = $1`, [c.req.param('id'), b.status]);
  return c.json({ ok: true });
});

// ───────────── Staff accounts ─────────────
adminRoutes.get('/staff', async (c) => {
  requireAdmin(c);
  return c.json({ staff: await q(`SELECT id, email, name, role, disabled, created_at FROM users WHERE role IN ('staff','admin') ORDER BY created_at`) });
});
adminRoutes.post('/staff', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ name: z.string().trim().min(2).max(120), email: zEmail, password: zPassword, role: z.enum(['staff', 'admin']) }));
  if (await one(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [b.email])) throw conflict('Dit e-mailadres is al in gebruik.');
  const r = await one(`INSERT INTO users (email, password_hash, name, role, email_verified_at) VALUES ($1,$2,$3,$4, now()) RETURNING id, email, name, role`, [b.email, await hashPassword(b.password), b.name, b.role]);
  await audit(u.id, 'create', 'staff', r.id, { email: b.email, role: b.role });
  return c.json(r);
});
adminRoutes.patch('/staff/:id', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ role: z.enum(['staff', 'admin']).optional(), disabled: z.boolean().optional() }));
  if (c.req.param('id') === u.id) throw badRequest('Je kunt je eigen rol of toegang niet wijzigen.');
  await q(`UPDATE users SET role = coalesce($2, role), disabled = coalesce($3, disabled) WHERE id = $1 AND role IN ('staff','admin')`, [c.req.param('id'), b.role ?? null, b.disabled ?? null]);
  if (b.disabled) await q(`DELETE FROM sessions WHERE user_id = $1`, [c.req.param('id')]);
  await audit(u.id, 'update', 'staff', c.req.param('id'), b);
  return c.json({ ok: true });
});
adminRoutes.get('/audit', async (c) => {
  requireAdmin(c);
  return c.json({ entries: await q(`SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC LIMIT 300`) });
});
