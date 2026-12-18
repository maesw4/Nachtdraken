// admin-management — the beheerpaneel API. Every route needs a staff role; configuration, money and destructive
// routes need the admin role. Roles come from public.admin_users (checked server-side on every request), never from
// the browser. Order status/cancel/refund live in manage-order-status and refund-order; image files are uploaded by
// the browser straight to Supabase Storage (bucket policies allow staff only) and only their public URL is saved here.
import { z } from 'zod';
import { one, pool, q, tx, type Db } from '../_shared/db.ts';
import { badRequest, conflict, HttpError, notFound } from '../_shared/errors.ts';
import { adminAuth, audit, body, createApp, rateLimit, requireAdmin, requireStaff, serve, zEmail, zPassword, type Env } from '../_shared/http.ts';
import { DEFAULT_SETTINGS, getSettings, saveSettingsSection, type Settings } from '../_shared/settings.ts';
import { activeProvider } from '../_shared/payments.ts';
import { emailProviderName, infoTable, itemsTable, queueEmail, renderBody, sendSoon, wrapLayout } from '../_shared/email.ts';
import { logEvent, segmentsFor, segmentSql } from '../_shared/crm.ts';
import { applyPoints } from '../_shared/loyalty.ts';
import { STATUS_LABELS } from '../_shared/orders.ts';
import { amsterdamParts, euro, normalizePostcode, slugify } from '../_shared/format.ts';
import { GeocoderUnavailable, lookupAddress } from '../_shared/delivery.ts';
import { env, functionsUrl } from '../_shared/env.ts';
import type { Context } from 'hono';

const app = createApp('admin-management');
app.use('*', async (c, next) => { if (c.req.method !== 'OPTIONS') requireStaff(c as Context<Env>); await next(); });

const zCents = z.number().int().min(0).max(10_000_000);
const zDateTime = z.string().datetime({ offset: true }).nullable().optional();
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
function uuidParam(c: Context, name = 'id') {
  const v = c.req.param(name) ?? '';
  if (!isUuid(v)) throw notFound();
  return v;
}

/** Bucket + path of a Supabase Storage public URL (null for other URLs, e.g. the bundled /catalog photos). */
function storageRef(url: string | null | undefined) {
  if (!url) return null;
  const m = /\/storage\/v1\/object\/public\/([a-z0-9-]+)\/(.+)$/.exec(url.split('?')[0]!);
  return m ? { bucket: m[1]!, path: decodeURIComponent(m[2]!) } : null;
}
/** Storage URLs must point at this project's own buckets; other values must be site-relative. */
const zImageUrl = z.string().max(500).refine((u) => u.startsWith('/') && !u.startsWith('//') || (!!env.supabaseUrl && u.startsWith(`${env.supabaseUrl}/storage/v1/object/public/`)),
  'Upload de afbeelding via het beheerpaneel.').nullable();

/** Removes replaced files from Storage (best effort: a leftover file is harmless, a failed save is not). */
async function removeStorageObject(url: string | null | undefined) {
  const ref = storageRef(url);
  if (!ref || !env.secretKey) return;
  try {
    const res = await fetch(`${env.supabaseUrl}/storage/v1/object/${ref.bucket}`, {
      method: 'DELETE', headers: { authorization: `Bearer ${env.secretKey}`, apikey: env.secretKey, 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: [ref.path] }),
    });
    if (!res.ok) console.error('[admin] storage remove failed', res.status);
  } catch (e) { console.error('[admin] storage remove failed', (e as Error).message); }
}

// ───────────── Dashboard ─────────────
app.get('/dashboard', async (c) => {
  const days = Math.min(Math.max(Number(c.req.query('days')) || 30, 1), 365);
  const paid = `o.payment_status in ('paid','partially_refunded','refunded') and o.status <> 'cancelled'`;
  const k = (await one<any>(`
    select coalesce(sum(o.total_cents - coalesce(p.refunded_cents,0)),0)::bigint revenue, count(*)::int orders,
           coalesce(avg(o.total_cents),0)::int aov, count(distinct o.customer_id)::int active_customers
      from orders o left join payments p on p.order_id = o.id and p.status = 'paid'
     where ${paid} and o.created_at > now() - make_interval(days => $1)`, [days]))!;
  const { ymd } = amsterdamParts();
  const today = (await one<any>(`select count(*)::int n, coalesce(sum(total_cents),0)::int rev from orders o where ${paid}
                                   and (o.created_at at time zone 'Europe/Amsterdam')::date = $1::date`, [ymd]))!;
  const returning = (await one<any>(`select count(*)::int n from customer_stats st where st.order_count >= 2 and st.last_order_at > now() - make_interval(days => $1)`, [days]))!.n;
  const totalCustomers = (await one<any>(`select count(*)::int n from customers where merged_into is null`))!.n;
  const series = await q(`select to_char(d, 'YYYY-MM-DD') as day,
        coalesce((select sum(o.total_cents) from orders o where ${paid} and (o.created_at at time zone 'Europe/Amsterdam')::date = d::date),0)::int as revenue,
        coalesce((select count(*) from orders o where ${paid} and (o.created_at at time zone 'Europe/Amsterdam')::date = d::date),0)::int as orders
      from generate_series(($1::date - ($2::int - 1)), $1::date, interval '1 day') d order by d`, [ymd, days]);
  const best = await q(`select oi.name, sum(oi.qty)::int qty, sum(oi.line_total_cents)::int revenue from order_items oi join orders o on o.id = oi.order_id
                         where ${paid} and o.created_at > now() - make_interval(days => $1) group by oi.name order by qty desc limit 8`, [days]);
  const recent = await q<any>(`select number, contact_name, total_cents, status, payment_status, created_at from orders order by created_at desc limit 8`);
  const byStatus = await q(`select status, count(*)::int n from orders where status in ('new','preparing','ready','out_for_delivery') group by status`);
  const openTickets = (await one<any>(`select count(*)::int n from support_tickets where status <> 'gesloten'`))!.n;
  const lowStock = await q(`select id, name, stock from products where deleted_at is null and available and stock is not null and stock <= low_stock_threshold order by stock limit 8`);
  return c.json({
    days, revenueCents: k.revenue, orders: k.orders, aovCents: k.aov, activeCustomers: k.active_customers, returningCustomers: returning,
    totalCustomers, todayOrders: today.n, todayRevenueCents: today.rev, series, bestSellers: best,
    recent: recent.map((r) => ({ ...r, statusLabel: STATUS_LABELS[r.status] })), byStatus, openTickets, lowStock,
    integrations: { payments: activeProvider(), email: emailProviderName() },
  });
});

// ───────────── Categories ─────────────
const categorySchema = z.object({
  name: z.string().trim().min(2, 'Vul een naam in.').max(80), slug: z.string().trim().max(80).optional(), description: z.string().max(500).default(''),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#EDEAE3'), imageUrl: zImageUrl.default(null),
  restriction: z.enum(['alcohol', 'tobacco']).nullable().default(null), sort: z.number().int().default(0), active: z.boolean().default(true),
});
app.get('/categories', async (c) => c.json({ categories: await q(`select c.*, (select count(*)::int from products p where p.category_id = c.id and p.deleted_at is null) as product_count from product_categories c order by sort, name`) }));
app.post('/categories', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, categorySchema);
  const slug = slugify(b.slug || b.name);
  if (await one(`select 1 from product_categories where slug = $1`, [slug])) throw conflict('Er bestaat al een categorie met deze naam/slug.');
  const r = (await one<any>(`insert into product_categories (slug, name, description, color, image_url, restriction, sort, active) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [slug, b.name, b.description, b.color, b.imageUrl, b.restriction, b.sort, b.active]))!;
  await audit(u.id, 'create', 'category', r.id, { name: b.name });
  return c.json(r, 201);
});
app.put('/categories/:id', async (c) => {
  const u = requireAdmin(c);
  const id = uuidParam(c);
  const b = await body(c, categorySchema);
  const slug = slugify(b.slug || b.name);
  if (await one(`select 1 from product_categories where slug = $1 and id <> $2`, [slug, id])) throw conflict('Er bestaat al een categorie met deze slug.');
  const prev = await one<any>(`select image_url from product_categories where id = $1`, [id]);
  if (!prev) throw notFound();
  const r = await one<any>(`update product_categories set slug=$2, name=$3, description=$4, color=$5, image_url=$6, restriction=$7, sort=$8, active=$9 where id = $1 returning *`,
    [id, slug, b.name, b.description, b.color, b.imageUrl, b.restriction, b.sort, b.active]);
  if (prev.image_url && prev.image_url !== b.imageUrl) await removeStorageObject(prev.image_url);
  await audit(u.id, 'update', 'category', id, b);
  return c.json(r);
});
app.delete('/categories/:id', async (c) => {
  const u = requireAdmin(c);
  const id = uuidParam(c);
  const n = (await one<any>(`select count(*)::int n from products where category_id = $1 and deleted_at is null`, [id]))!.n;
  if (n > 0) throw conflict(`Deze categorie bevat nog ${n} producten. Verplaats of verwijder die eerst.`);
  const r = await one<any>(`delete from product_categories where id = $1 returning image_url`, [id]);
  if (!r) throw notFound();
  await removeStorageObject(r.image_url);
  await audit(u.id, 'delete', 'category', id);
  return c.json({ ok: true });
});

// ───────────── Products ─────────────
app.get('/products', async (c) => {
  const s = await getSettings();
  const qs = c.req.query();
  const where = ['p.deleted_at is null'];
  const params: unknown[] = [s.legal.alcoholSalesEnabled];
  if (qs.q) { params.push(`%${qs.q}%`); where.push(`(p.name ilike $${params.length} or p.slug ilike $${params.length})`); }
  if (qs.category && isUuid(qs.category)) { params.push(qs.category); where.push(`p.category_id = $${params.length}`); }
  if (qs.filter === 'unavailable') where.push(`(not p.available or (p.stock is not null and p.stock <= 0))`);
  if (qs.filter === 'promo') where.push(`p.promo_price_cents is not null`);
  if (qs.filter === 'bundles') where.push(`p.is_bundle`);
  if (qs.filter === 'lowstock') where.push(`p.stock is not null and p.stock > 0 and p.stock <= p.low_stock_threshold`);
  if (qs.filter === 'soldout') where.push(`p.stock is not null and p.stock <= 0`);
  if (qs.filter === 'nophoto') where.push(`coalesce(p.image_url, '') = ''`);
  const rows = await q<any>(`select public.product_json(p, c, $1) as dto, p.price_cents, p.promo_price_cents, p.stock, p.available, p.sort,
                                    p.low_stock_threshold, p.hide_when_sold_out, public.stock_status(p) as stock_status
                               from products p left join product_categories c on c.id = p.category_id
                              where ${where.join(' and ')} order by c.sort nulls last, p.sort, p.name`, params);
  return c.json({ products: rows.map((r) => ({ ...r.dto, raw: { price_cents: r.price_cents, promo_price_cents: r.promo_price_cents, stock: r.stock, available: r.available, sort: r.sort,
    low_stock_threshold: r.low_stock_threshold, hide_when_sold_out: r.hide_when_sold_out, stock_status: r.stock_status } })) });
});

app.get('/products/:id', async (c) => {
  const id = uuidParam(c);
  const p = await one<any>(`select p.*, i.credit as image_credit, i.source_url as image_source_url, i.license as image_license
                              from products p left join lateral (select * from product_images x where x.product_id = p.id order by x.is_primary desc, x.sort limit 1) i on true
                             where p.id = $1 and p.deleted_at is null`, [id]);
  if (!p) throw notFound();
  const bundleItems = await q(`select b.product_id, b.qty, pr.name from bundle_items b join products pr on pr.id = b.product_id where b.bundle_id = $1`, [id]);
  const lowest30 = (await one<any>(`select min(price_cents)::int m from price_history where product_id = $1 and created_at > now() - interval '30 days'`, [id]))?.m ?? null;
  const sold = (await one<any>(`select coalesce(sum(oi.qty),0)::int n from order_items oi join orders o on o.id = oi.order_id where oi.product_id = $1 and o.payment_status in ('paid','partially_refunded')`, [id]))!.n;
  const movements = await q(`select change, stock_after, reason, created_at from inventory_movements where product_id = $1 order by created_at desc limit 20`, [id]);
  return c.json({ product: p, bundleItems, lowestPrice30dCents: lowest30, sold, movements });
});

const productSchema = z.object({
  name: z.string().trim().min(2, 'Vul een productnaam in.').max(120), slug: z.string().trim().max(80).optional(),
  description: z.string().max(4000).default(''), categoryId: z.string().uuid().nullable(),
  priceCents: zCents, promoPriceCents: zCents.nullable().default(null), promoStartsAt: zDateTime, promoEndsAt: zDateTime,
  depositCents: zCents.default(0), unitLabel: z.string().max(40).default(''), unitPriceLabel: z.string().max(40).default(''),
  points: z.number().int().min(0).max(100000).default(0), imageUrl: zImageUrl.default(null),
  imageCredit: z.string().trim().max(300).default(''), imageLicense: z.string().trim().max(80).default(''),
  imageSourceUrl: z.union([z.literal(''), z.string().trim().url('Vul een geldige bron-URL in (https://…).').max(500).refine((u) => /^https?:\/\//.test(u), 'Alleen http(s)-links.')]).default(''),
  imageWidth: z.number().int().min(1).max(10000).nullable().optional(), imageHeight: z.number().int().min(1).max(10000).nullable().optional(),
  stock: z.number().int().min(0).max(1_000_000).nullable().default(null), available: z.boolean().default(true),
  // The stock the form was loaded with: if orders changed it in the meantime, saving must not silently overwrite it.
  stockBase: z.number().int().nullable().optional(),
  lowStockThreshold: z.number().int().min(0).max(100000).default(5), hideWhenSoldOut: z.boolean().default(false),
  ageRestricted: z.boolean().default(false), isBundle: z.boolean().default(false), featured: z.boolean().default(false),
  isNew: z.boolean().default(false), tags: z.array(z.string().max(40)).max(20).default([]), sort: z.number().int().default(0),
  bundleItems: z.array(z.object({ productId: z.string().uuid(), qty: z.number().int().min(1).max(99) })).max(30).default([]),
}).refine((p) => p.promoPriceCents == null || p.promoPriceCents < p.priceCents, { message: 'De actieprijs moet lager zijn dan de normale prijs.', path: ['promoPriceCents'] })
  .refine((p) => !p.promoStartsAt || !p.promoEndsAt || new Date(p.promoStartsAt) < new Date(p.promoEndsAt), { message: 'De einddatum van de actie moet na de startdatum liggen.', path: ['promoEndsAt'] });

async function setActor(db: Db, userId: string, reason = 'admin') {
  await db.query(`select set_config('nachtdraken.actor', $1, true), set_config('nachtdraken.stock_reason', $2, true)`, [userId, reason]);
}

/** Saves the primary photo as a product_images row (the trigger copies its URL to products.image_url). */
async function savePrimaryImage(db: Db, productId: string, b: z.infer<typeof productSchema>, userId: string) {
  const cur = await one<any>(`select * from product_images where product_id = $1 and is_primary for update`, [productId], db);
  if (!b.imageUrl) {
    if (cur) await db.query(`delete from product_images where id = $1`, [cur.id]);
    return cur?.url ?? null;
  }
  const ref = storageRef(b.imageUrl);
  const vals = [b.imageUrl, ref?.bucket ?? null, ref?.path ?? null, b.name, b.imageCredit, b.imageSourceUrl, b.imageLicense, b.imageWidth ?? null, b.imageHeight ?? null];
  if (cur) {
    await db.query(`update product_images set url=$2, storage_bucket=$3, storage_path=$4, alt=$5, credit=$6, source_url=$7, license=$8,
                      width = coalesce($9, case when url = $2 then width end), height = coalesce($10, case when url = $2 then height end) where id = $1`, [cur.id, ...vals]);
    return cur.url !== b.imageUrl ? cur.url : null;
  }
  await db.query(`insert into product_images (url, storage_bucket, storage_path, alt, credit, source_url, license, width, height, product_id, is_primary, created_by)
                  values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11)`, [...vals, productId, userId]);
  return null;
}

async function saveProduct(id: string | null, b: z.infer<typeof productSchema>, userId: string) {
  let slug = slugify(b.slug || b.name);
  if (!slug) throw badRequest('Vul een productnaam in.');
  const { row, replaced } = await tx(async (db) => {
    await setActor(db, userId, id ? 'correctie' : 'nieuw product');
    if (await one(`select 1 from products where slug = $1 and ($2::uuid is null or id <> $2)`, [slug, id], db)) slug = `${slug}-${crypto.randomUUID().slice(0, 4)}`;
    if (b.categoryId && !(await one(`select 1 from product_categories where id = $1`, [b.categoryId], db))) throw badRequest('Onbekende categorie.');
    if (id && b.stockBase !== undefined) {
      const cur = await one<any>(`select stock from products where id = $1 for update`, [id], db);
      if (cur && cur.stock !== b.stockBase && cur.stock !== b.stock) {
        throw conflict(`De voorraad is intussen gewijzigd door een bestelling (nu ${cur.stock ?? 'niet bijgehouden'}). Herlaad de pagina en pas de voorraad opnieuw aan.`, 'stock_changed');
      }
    }
    const vals = [slug, b.name, b.description, b.categoryId, b.priceCents, b.promoPriceCents, b.promoStartsAt ?? null, b.promoEndsAt ?? null,
      b.depositCents, b.unitLabel, b.unitPriceLabel, b.points, b.stock, b.available, b.ageRestricted, b.isBundle, b.featured, b.isNew, b.tags, b.sort,
      b.lowStockThreshold, b.hideWhenSoldOut];
    let row: any;
    if (id) {
      if (!(await one(`select 1 from products where id = $1 and deleted_at is null for update`, [id], db))) throw notFound();
      row = await one(`update products set slug=$2, name=$3, description=$4, category_id=$5, price_cents=$6, promo_price_cents=$7, promo_starts_at=$8, promo_ends_at=$9,
              deposit_cents=$10, unit_label=$11, unit_price_label=$12, points=$13, stock=$14, available=$15, age_restricted=$16, is_bundle=$17,
              featured=$18, is_new=$19, tags=$20, sort=$21, low_stock_threshold=$22, hide_when_sold_out=$23 where id = $1 returning id`, [id, ...vals], db);
    } else {
      row = await one(`insert into products (slug, name, description, category_id, price_cents, promo_price_cents, promo_starts_at, promo_ends_at, deposit_cents,
              unit_label, unit_price_label, points, stock, available, age_restricted, is_bundle, featured, is_new, tags, sort, low_stock_threshold, hide_when_sold_out)
              values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) returning id`, vals, db);
    }
    const replaced = await savePrimaryImage(db, row.id, b, userId);
    await db.query(`delete from bundle_items where bundle_id = $1`, [row.id]);
    if (b.isBundle) for (const bi of b.bundleItems) {
      if (bi.productId === row.id) throw badRequest('Een pakket kan zichzelf niet bevatten.');
      await db.query(`insert into bundle_items (bundle_id, product_id, qty) values ($1,$2,$3) on conflict (bundle_id, product_id) do update set qty = excluded.qty`, [row.id, bi.productId, bi.qty]);
    }
    await db.query(`insert into audit_logs (user_id, action, entity, entity_id, data) values ($1,$2,'product',$3,$4)`,
      [userId, id ? 'update' : 'create', row.id, JSON.stringify({ name: b.name, priceCents: b.priceCents, promoPriceCents: b.promoPriceCents, points: b.points, stock: b.stock })]);
    return { row: (await one<any>(`select * from products where id = $1`, [row.id], db))!, replaced };
  });
  if (replaced && !(await one(`select 1 from product_images where url = $1`, [replaced]))) await removeStorageObject(replaced);
  return row;
}
app.post('/products', async (c) => {
  const u = requireStaff(c);
  return c.json(await saveProduct(null, await body(c, productSchema), u.id), 201);
});
app.put('/products/:id', async (c) => {
  const u = requireStaff(c);
  return c.json(await saveProduct(uuidParam(c), await body(c, productSchema), u.id));
});
// Quick inline updates from the product list (price, stock, availability)
app.patch('/products/:id', async (c) => {
  const u = requireStaff(c);
  const id = uuidParam(c);
  const b = await body(c, z.object({
    available: z.boolean().optional(), stock: z.number().int().min(0).max(1_000_000).nullable().optional(), priceCents: zCents.optional(),
    // Replenish (positive) or correct (negative) relative to the CURRENT stock, so orders placed meanwhile are never overwritten.
    addStock: z.number().int().min(-1_000_000).max(1_000_000).optional(),
    lowStockThreshold: z.number().int().min(0).max(100000).optional(), hideWhenSoldOut: z.boolean().optional(),
  }));
  const r = await tx(async (db) => {
    await setActor(db, u.id, b.addStock !== undefined ? (b.addStock >= 0 ? 'aangevuld' : 'correctie') : 'voorraadtelling');
    const prev = await one<any>(`select * from products where id = $1 and deleted_at is null for update`, [id], db);
    if (!prev) throw notFound();
    if (b.addStock !== undefined) {
      if (b.stock !== undefined) throw badRequest('Geef óf een nieuwe voorraad óf een aanvulling op.');
      if (prev.stock + b.addStock < 0 && prev.stock !== null) throw badRequest(`De voorraad kan niet onder 0 komen (nu ${prev.stock}).`);
      b.stock = Math.max(0, (prev.stock ?? 0) + b.addStock);
    }
    if (b.priceCents !== undefined && prev.promo_price_cents != null && prev.promo_price_cents >= b.priceCents) throw badRequest('De nieuwe prijs moet hoger zijn dan de actieprijs.');
    return one(`update products set available = coalesce($2, available), stock = case when $3::boolean then $4::int else stock end,
                       price_cents = coalesce($5, price_cents), low_stock_threshold = coalesce($6, low_stock_threshold),
                       hide_when_sold_out = coalesce($7, hide_when_sold_out) where id = $1 returning *, public.stock_status(products.*) as stock_status`,
      [id, b.available ?? null, b.stock !== undefined, b.stock ?? null, b.priceCents ?? null, b.lowStockThreshold ?? null, b.hideWhenSoldOut ?? null], db);
  });
  await audit(u.id, 'update', 'product', id, b);
  return c.json(r);
});
app.delete('/products/:id', async (c) => {
  const u = requireAdmin(c);
  const id = uuidParam(c);
  // Soft delete: order history keeps referring to the product.
  const r = await one(`update products set deleted_at = now(), available = false, slug = slug || '-verwijderd-' || substr(md5(random()::text),1,6) where id = $1 and deleted_at is null returning id`, [id]);
  if (!r) throw notFound();
  await q(`delete from cart_items where product_id = $1`, [id]);
  await audit(u.id, 'delete', 'product', id);
  return c.json({ ok: true });
});

// ───────────── Website analytics (admins only) ─────────────
// Aggregated in the database (analytics_report); the browser never receives individual events or session ids.
const RANGES: Record<string, { days: number | null; bucket: 'hour' | 'day' | 'week' }> = {
  today: { days: 0, bucket: 'hour' }, '7d': { days: 7, bucket: 'day' }, '30d': { days: 30, bucket: 'day' },
  '90d': { days: 90, bucket: 'week' }, all: { days: null, bucket: 'week' },
};
app.get('/analytics', async (c) => {
  requireAdmin(c);
  const range = RANGES[c.req.query('range') ?? '7d'] ? (c.req.query('range') ?? '7d') : '7d';
  const cfg = RANGES[range];
  // Periods follow the Amsterdam calendar day: "Vandaag" starts at local midnight.
  const from = (await one<{ f: string }>(
    `select case when $1::int is null then coalesce((select least(min(started_at), (select min(paid_at) from orders where paid_at is not null)) from analytics_sessions), now() - interval '7 days')
                 else (date_trunc('day', now() at time zone 'Europe/Amsterdam') - make_interval(days => greatest($1::int - 1, 0))) at time zone 'Europe/Amsterdam' end as f`,
    [cfg.days]))!.f;
  const bucket = range === 'all' && Date.now() - new Date(from).getTime() < 120 * 864e5 ? 'day' : cfg.bucket;
  const r = await one<{ r: any }>(`select public.analytics_report($1::timestamptz, now() + interval '1 minute', $2) r`, [from, bucket]);
  return c.json({ range, from, bucket, ...r!.r });
});

// ───────────── Orders (read) ─────────────
app.get('/orders', async (c) => {
  const qs = c.req.query();
  const where: string[] = ['true'];
  const params: unknown[] = [];
  if (qs.status) { params.push(qs.status.split(',').slice(0, 10)); where.push(`o.status = any($${params.length}::text[])`); }
  if (qs.q) { params.push(`%${qs.q}%`); const i = params.length; where.push(`(o.number ilike $${i} or o.contact_name ilike $${i} or o.contact_email ilike $${i} or o.postcode ilike $${i} or o.street ilike $${i})`); }
  if (qs.from && /^\d{4}-\d{2}-\d{2}$/.test(qs.from)) { params.push(qs.from); where.push(`o.created_at >= $${params.length}::date`); }
  if (qs.to && /^\d{4}-\d{2}-\d{2}$/.test(qs.to)) { params.push(qs.to); where.push(`o.created_at < $${params.length}::date + 1`); }
  if (qs.customer && isUuid(qs.customer)) { params.push(qs.customer); where.push(`o.customer_id = $${params.length}`); }
  const limit = Math.min(Number(qs.limit) || 50, 200), offset = Math.max(0, Number(qs.offset) || 0);
  const rows = await q<any>(`select o.id, o.number, o.status, o.payment_status, o.payment_method, o.contact_name, o.contact_phone, o.street, o.house_number, o.addition,
                               o.postcode, o.city, o.total_cents, o.created_at, o.estimated_delivery_at, o.contains_age_restricted, o.id_check_status, o.instructions,
                               (select count(*)::int from order_items i where i.order_id = o.id) item_count, (cu.user_id is not null) registered
                          from orders o join customers cu on cu.id = o.customer_id
                         where ${where.join(' and ')} order by o.created_at desc limit ${limit} offset ${offset}`, params);
  const total = (await one<any>(`select count(*)::int n from orders o where ${where.join(' and ')}`, params))!.n;
  return c.json({ orders: rows.map((r) => ({ ...r, statusLabel: STATUS_LABELS[r.status] })), total });
});

app.get('/orders/:id', async (c) => {
  const ref = c.req.param('id');
  const o = await one<any>(`select o.*, z.name as zone_name, cu.user_id, coalesce(l.balance, 0) as points_balance, pr.full_name as id_checked_by_name
                              from orders o join customers cu on cu.id = o.customer_id left join loyalty_accounts l on l.customer_id = cu.id
                              left join delivery_zones z on z.id = o.zone_id left join profiles pr on pr.id = o.id_checked_by
                             where ${isUuid(ref) ? 'o.id = $1::uuid' : 'o.number = upper($1)'}`, [ref]);
  if (!o) throw notFound('Bestelling niet gevonden.');
  const [items, history, notes, payments, emails, code, reward, tickets] = await Promise.all([
    q(`select * from order_items where order_id = $1 order by id`, [o.id]),
    q<any>(`select h.*, p.full_name as user_name from order_status_history h left join profiles p on p.id = h.user_id where order_id = $1 order by created_at, h.id`, [o.id]),
    q(`select n.*, p.full_name as author_name from order_notes n left join profiles p on p.id = n.author_id where order_id = $1 order by created_at desc`, [o.id]),
    q(`select provider, provider_payment_id, status, method, amount_cents, refunded_cents, created_at, updated_at from payments where order_id = $1 order by created_at`, [o.id]),
    q(`select id, template_key, to_email, subject, status, created_at, sent_at, delivered_at, error from email_logs where order_id = $1 order by created_at`, [o.id]),
    o.discount_code_id ? one(`select code, kind, value from discount_codes where id = $1`, [o.discount_code_id]) : null,
    o.redemption_id ? one(`select reward_name as name, points as points_cost, discount_cents from loyalty_redemptions where id = $1`, [o.redemption_id]) : null,
    q(`select id, number, subject, status, created_at from support_tickets where order_id = $1`, [o.id]),
  ]);
  delete o.access_token_hash;
  delete o.idempotency_key;
  return c.json({ order: { ...o, statusLabel: STATUS_LABELS[o.status], registered: !!o.user_id }, items,
    history: history.map((h) => ({ ...h, label: STATUS_LABELS[h.status] ?? h.status })), notes, payments, emails, code, reward, tickets });
});

// ───────────── Customers / CRM ─────────────
app.get('/customers', async (c) => {
  const s = await getSettings();
  const qs = c.req.query();
  const where = ['c.merged_into is null'];
  const params: unknown[] = [];
  if (qs.q) { params.push(`%${qs.q}%`); const i = params.length; where.push(`(c.name ilike $${i} or c.email ilike $${i} or c.phone ilike $${i})`); }
  if (qs.type === 'registered') where.push('c.user_id is not null');
  if (qs.type === 'guest') where.push('c.user_id is null');
  if (qs.segment) { const sql = segmentSql(qs.segment, s); if (sql) where.push(sql); }
  const sorts: Record<string, string> = {
    recent: 'st.last_order_at desc nulls last', spent: 'st.total_spent_cents desc', orders: 'st.order_count desc',
    points: 'coalesce(l.balance, 0) desc', created: 'c.created_at desc', name: 'c.name',
  };
  const limit = Math.min(Number(qs.limit) || 50, 500), offset = Math.max(0, Number(qs.offset) || 0);
  const from = `customers c join customer_stats st on st.customer_id = c.id left join loyalty_accounts l on l.customer_id = c.id`;
  const rows = await q<any>(`select c.id, c.name, c.email, c.phone, coalesce(l.balance, 0) as points_balance, c.status, c.marketing_consent, c.created_at,
                               (c.user_id is not null) registered, c.email_verified, st.order_count, st.total_spent_cents, st.last_order_at, st.first_order_at
                          from ${from} where ${where.join(' and ')} order by ${sorts[qs.sort ?? 'recent'] ?? sorts.recent} limit ${limit} offset ${offset}`, params);
  const total = (await one<any>(`select count(*)::int n from ${from} where ${where.join(' and ')}`, params))!.n;
  const segCounts: Record<string, number> = {};
  for (const seg of ['nieuw', 'terugkerend', 'vip', 'inactief', 'grote_besteder', 'geen_bestelling']) {
    segCounts[seg] = (await one<any>(`select count(*)::int n from customers c join customer_stats st on st.customer_id = c.id where c.merged_into is null and ${segmentSql(seg, s)}`))!.n;
  }
  return c.json({
    customers: rows.map((r) => ({ ...r, aovCents: r.order_count ? Math.round(r.total_spent_cents / r.order_count) : 0, segments: segmentsFor(r, s) })),
    total, segmentCounts: segCounts,
  });
});

app.get('/customers/:id', async (c) => {
  const s = await getSettings();
  const id = uuidParam(c);
  const cu = await one<any>(`select c.*, st.order_count, st.total_spent_cents, st.last_order_at, st.first_order_at, coalesce(l.balance, 0) as points_balance,
                                    coalesce(a.role, case when c.user_id is not null then 'customer' end) as role
                               from customers c join customer_stats st on st.customer_id = c.id left join loyalty_accounts l on l.customer_id = c.id
                               left join admin_users a on a.user_id = c.user_id and a.active where c.id = $1`, [id]);
  if (!cu) throw notFound('Klant niet gevonden.');
  delete cu.unsubscribe_token;
  const [orders, points, notes, events, tickets, emails, addresses, possibleGuests, redemptions] = await Promise.all([
    q<any>(`select id, number, status, payment_status, total_cents, created_at from orders where customer_id = $1 order by created_at desc`, [cu.id]),
    q(`select t.*, o.number as order_number from loyalty_transactions t left join orders o on o.id = t.order_id where t.customer_id = $1 order by t.created_at desc, t.id desc`, [cu.id]),
    q(`select n.*, p.full_name as author_name from customer_notes n left join profiles p on p.id = n.author_id where customer_id = $1 order by created_at desc`, [cu.id]),
    q(`select * from customer_events where customer_id = $1 order by created_at desc limit 100`, [cu.id]),
    q(`select id, number, subject, status, created_at from support_tickets where customer_id = $1 order by created_at desc`, [cu.id]),
    q(`select id, template_key, to_email, subject, status, created_at, sent_at, delivered_at, error from email_logs
         where customer_id = $1 or (customer_id is null and lower(to_email) = lower($2)) order by created_at desc limit 100`, [cu.id, cu.email]),
    q(`select * from addresses where customer_id = $1`, [cu.id]),
    // Guest profiles with the same e-mail stay separate until the account holder confirms the address.
    cu.user_id ? q(`select id, created_at from customers where user_id is null and merged_into is null and lower(email) = lower($1)`, [cu.email]) : Promise.resolve([]),
    q(`select id, reward_name, points, discount_cents, status, created_at from loyalty_redemptions where customer_id = $1 order by created_at desc`, [cu.id]),
  ]);
  return c.json({
    customer: { ...cu, registered: !!cu.user_id, aovCents: cu.order_count ? Math.round(cu.total_spent_cents / cu.order_count) : 0, segments: segmentsFor(cu, s) },
    orders: orders.map((o) => ({ ...o, statusLabel: STATUS_LABELS[o.status] })), points, notes, events, tickets, emails, addresses,
    unverifiedGuestProfiles: possibleGuests, redemptions,
  });
});
app.post('/customers/:id/notes', async (c) => {
  const u = requireStaff(c);
  const id = uuidParam(c);
  const b = await body(c, z.object({ body: z.string().trim().min(1, 'Schrijf een notitie.').max(2000) }));
  if (!(await one(`select 1 from customers where id = $1`, [id]))) throw notFound();
  await q(`insert into customer_notes (customer_id, author_id, body) values ($1,$2,$3)`, [id, u.id, b.body]);
  return c.json({ ok: true }, 201);
});
app.patch('/customers/:id', async (c) => {
  const u = requireStaff(c);
  const id = uuidParam(c);
  const b = await body(c, z.object({ status: z.enum(['actief', 'geblokkeerd']).optional(), revokeMarketing: z.boolean().optional() }));
  if (!(await one(`select 1 from customers where id = $1`, [id]))) throw notFound();
  if (b.status) {
    await q(`update customers set status = $2 where id = $1`, [id, b.status]);
    await logEvent(pool, id, 'klant', b.status === 'geblokkeerd' ? 'Klant geblokkeerd' : 'Blokkade opgeheven');
  }
  // Staff may only withdraw consent (e.g. on request by phone), never grant it on behalf of a customer.
  if (b.revokeMarketing) {
    await q(`update customers set marketing_consent = false, marketing_consent_at = now(), marketing_consent_source = 'medewerker' where id = $1`, [id]);
    await logEvent(pool, id, 'toestemming', 'Marketingtoestemming ingetrokken door medewerker');
  }
  await audit(u.id, 'update', 'customer', id, b);
  return c.json({ ok: true });
});
// Manual points correction (admins). Double submits are blocked with the x-idempotency-key header.
app.post('/customers/:id/points', async (c) => {
  const u = requireAdmin(c);
  const id = uuidParam(c);
  const b = await body(c, z.object({ points: z.number().int().min(-100000).max(100000).refine((x) => x !== 0, 'Vul een aantal punten in.'), description: z.string().trim().min(3, 'Geef een omschrijving.').max(200) }));
  const cu = await one<any>(`select user_id from customers where id = $1`, [id]);
  if (!cu) throw notFound('Klant niet gevonden.');
  if (!cu.user_id) throw badRequest('Alleen klanten met een account sparen punten.');
  const key = (c.req.header('x-idempotency-key') ?? '').trim().slice(0, 100) || crypto.randomUUID();
  const applied = await tx((db) => applyPoints(db, { customerId: id, type: 'adjustment', points: b.points, description: b.description, key: `adjust:${key}`, createdBy: u.id }));
  if (applied) await audit(u.id, 'points_adjustment', 'customer', id, b);
  return c.json({ ok: true, duplicate: !applied });
});

// ───────────── Simple CRUD resources ─────────────
function crud<S extends z.ZodTypeAny>(name: string, table: string, schema: S, cols: Record<string, string>, orderBy: string, adminOnly = true, imageCol?: string) {
  const keys = Object.keys(cols);
  const pk = table === 'postcode_rules' ? 'pc4' : 'id';
  const checkId = (c: Context) => {
    const v = c.req.param('id') ?? '';
    if (pk === 'id' ? !isUuid(v) : !/^[1-9][0-9]{3}$/.test(v)) throw notFound();
    return v;
  };
  const guard = (c: Context<Env>) => (adminOnly ? requireAdmin(c) : requireStaff(c));
  app.get(`/${name}`, async (c) => c.json({ items: await q(`select * from ${table} order by ${orderBy}`) }));
  app.post(`/${name}`, async (c) => {
    const u = guard(c);
    const b: any = await body(c, schema);
    try {
      const r = await one<any>(`insert into ${table} (${keys.map((k) => cols[k]).join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning *`, keys.map((k) => b[k] ?? null));
      await audit(u.id, 'create', name, r[pk], b);
      return c.json(r, 201);
    } catch (e: any) {
      if (e?.code === '23505') throw conflict('Dit bestaat al.');
      throw e;
    }
  });
  app.put(`/${name}/:id`, async (c) => {
    const u = guard(c);
    const id = checkId(c);
    const b: any = await body(c, schema);
    const prev = imageCol ? await one<any>(`select ${imageCol} as img from ${table} where ${pk} = $1`, [id]) : null;
    try {
      const r = await one(`update ${table} set ${keys.map((k, i) => `${cols[k]} = $${i + 2}`).join(', ')} where ${pk} = $1 returning *`, [id, ...keys.map((k) => b[k] ?? null)]);
      if (!r) throw notFound();
      if (prev?.img && prev.img !== b.imageUrl) await removeStorageObject(prev.img);
      await audit(u.id, 'update', name, id, b);
      return c.json(r);
    } catch (e: any) {
      if (e?.code === '23505') throw conflict('Dit bestaat al.');
      throw e;
    }
  });
  app.delete(`/${name}/:id`, async (c) => {
    const u = guard(c);
    const id = checkId(c);
    try {
      const r = await one<any>(`delete from ${table} where ${pk} = $1 returning *`, [id]);
      if (!r) throw notFound();
      if (imageCol) await removeStorageObject(r[imageCol]);
    } catch (e: any) {
      if (e?.code === '23503') throw conflict('Dit wordt nog gebruikt en kan niet worden verwijderd. Zet het op inactief.');
      throw e;
    }
    await audit(u.id, 'delete', name, id);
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
  maxUses: 'max_uses', maxUsesPerCustomer: 'max_uses_per_customer', firstOrderOnly: 'first_order_only', active: 'active' }, 'created_at desc');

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

const zIds = (max: number) => z.array(z.string().uuid()).max(max, `Kies maximaal ${max} producten.`).transform((a) => [...new Set(a)]).default([]);
const zInternalLink = z.string().max(300).regex(/^$|^\/[^\s]*$/, 'Gebruik een link binnen de winkel, die begint met /').default('');

crud('banners', 'promotions', z.object({
  eyebrow: z.string().trim().max(40).default(''),
  title: z.string().trim().min(2).max(120), subtitle: z.string().max(300).default(''), ctaLabel: z.string().max(40).default(''),
  ctaHref: z.string().max(300).regex(/^\/[^\s]*$|^https:\/\//, 'Gebruik een link die begint met / of https://').default('/winkel'),
  imageUrl: zImageUrl.default(null), theme: z.enum(['nacht', 'vuur', 'gloed', 'maan', 'bes', 'mint', 'lucht', 'paars']).default('nacht'),
  productIds: zIds(6),
  active: z.boolean().default(true), sort: z.number().int().default(0), startsAt: zDateTime, endsAt: zDateTime,
}), { eyebrow: 'eyebrow', title: 'title', subtitle: 'subtitle', ctaLabel: 'cta_label', ctaHref: 'cta_href', imageUrl: 'image_url', theme: 'theme', productIds: 'product_ids',
  active: 'active', sort: 'sort', startsAt: 'starts_at', endsAt: 'ends_at' }, 'sort', false, 'image_url');

crud('collections', 'collections', z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,60}$/, 'Gebruik 2–60 kleine letters, cijfers of streepjes.'),
  title: z.string().trim().min(2).max(80), subtitle: z.string().max(200).default(''),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Gebruik een kleurcode zoals #FFB27A.').default('#FFE3C2'),
  imageUrl: zImageUrl.default(null), productIds: zIds(60), active: z.boolean().default(true), sort: z.number().int().default(0),
}), { slug: 'slug', title: 'title', subtitle: 'subtitle', color: 'color', imageUrl: 'image_url', productIds: 'product_ids', active: 'active', sort: 'sort' },
'sort, title', false, 'image_url');

crud('home-sections', 'home_sections', z.object({
  title: z.string().trim().min(2).max(80), subtitle: z.string().max(200).default(''),
  kind: z.enum(['popular', 'deals', 'new', 'again', 'bundles', 'categories', 'products', 'collection', 'occasions']),
  categorySlugs: z.array(z.string().regex(/^[a-z0-9-]+$/)).max(12).default([]), productIds: zIds(40),
  collectionId: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.string().uuid().nullable()), link: zInternalLink,
  maxItems: z.number().int().min(1).max(40).default(12), active: z.boolean().default(true), sort: z.number().int().default(0),
}).refine((s) => s.kind !== 'categories' || s.categorySlugs.length > 0, { message: 'Kies minstens één categorie.', path: ['categorySlugs'] })
  .refine((s) => s.kind !== 'products' || s.productIds.length > 0, { message: 'Kies minstens één product.', path: ['productIds'] })
  .refine((s) => s.kind !== 'collection' || !!s.collectionId, { message: 'Kies een collectie.', path: ['collectionId'] }),
{ title: 'title', subtitle: 'subtitle', kind: 'kind', categorySlugs: 'category_slugs', productIds: 'product_ids', collectionId: 'collection_id', link: 'link',
  maxItems: 'max_items', active: 'active', sort: 'sort' }, 'sort', false);

crud('faqs', 'faqs', z.object({
  question: z.string().trim().min(3).max(300), answer: z.string().trim().min(3).max(3000), sort: z.number().int().default(0), active: z.boolean().default(true),
}), { question: 'question', answer: 'answer', sort: 'sort', active: 'active' }, 'sort', false);

crud('reviews', 'reviews', z.object({
  author: z.string().trim().min(1).max(80), city: z.string().max(80).default(''), rating: z.number().int().min(1).max(5),
  body: z.string().trim().min(3).max(1000), approved: z.boolean().default(false),
}), { author: 'author', city: 'city', rating: 'rating', body: 'body', approved: 'approved' }, 'created_at desc', false);

app.get('/discount-codes-usage', async (c) => c.json({ usage: await q(`select code_id, count(*) filter (where not released)::int used from discount_redemptions group by code_id`) }));

// ───────────── Settings ─────────────
app.get('/settings', async (c) => c.json({ settings: await getSettings(), defaults: DEFAULT_SETTINGS }));

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Gebruik het formaat UU:MM.');
const settingSchemas: { [K in keyof Settings]: z.ZodType<Settings[K]> } = {
  store: z.object({ name: z.string().min(1).max(80), tagline: z.string().max(120), phone: z.string().max(30), whatsapp: z.string().max(30).regex(/^$|^\+?\d{8,15}$/, 'WhatsApp-nummer alleen cijfers, bv. 31612345678'),
    email: z.union([z.literal(''), z.string().email('Vul een geldig e-mailadres in.')]), street: z.string().max(120), postcode: z.string().max(10), city: z.string().max(80), kvk: z.string().max(20), btw: z.string().max(20) }),
  hours: z.object({ days: z.array(z.object({ day: z.number().int().min(0).max(6), open: hhmm, close: hhmm, closed: z.boolean() })).length(7), lastOrderMinutesBeforeClose: z.number().int().min(0).max(120) }),
  delivery: z.object({ originLat: z.number().min(50.5).max(53.8), originLng: z.number().min(3.2).max(7.3), freeDeliveryFromCents: zCents, outOfAreaMessage: z.string().max(300) }),
  loyalty: z.object({ enabled: z.boolean(), welcomePoints: z.number().int().min(0).max(10000), rewardReminderEnabled: z.boolean(), awardOn: z.enum(['paid', 'delivered']).default('paid') }),
  crm: z.object({ vipSpentCents: zCents, vipOrders: z.number().int().min(1), inactiveDays: z.number().int().min(1), newDays: z.number().int().min(1), highSpendAovCents: zCents }),
  homepage: z.object({ heroTitle: z.string().min(3).max(120), heroSubtitle: z.string().max(300), featuredProductIds: z.array(z.string().uuid()).max(24),
    showDeals: z.boolean(), showBundles: z.boolean(), showNew: z.boolean(), showReviews: z.boolean(), announcement: z.string().max(200) }),
  legal: z.object({ alcoholSalesEnabled: z.boolean(), alcoholLicence: z.string().max(120) })
    .refine((l) => !l.alcoholSalesEnabled || l.alcoholLicence.trim().length >= 3, { message: 'Vul je vergunning-/registratienummer in voordat je alcoholverkoop aanzet.', path: ['alcoholLicence'] }),
  automations: z.object({ abandonedCartHours: z.number().int().min(1).max(72), reactivationDays: z.number().int().min(7).max(365), birthdayEnabled: z.boolean() }),
};
app.put('/settings/:section', async (c) => {
  const u = requireAdmin(c);
  const section = c.req.param('section') as keyof Settings;
  const schema = Object.hasOwn(settingSchemas, section) ? settingSchemas[section] : null;
  if (!schema) throw notFound();
  const b = await body(c, schema);
  await saveSettingsSection(section, b, u.id);
  await audit(u.id, 'update', 'settings', section, b as object);
  return c.json({ settings: await getSettings() });
});

// Geocode the shop address to set the delivery origin
app.post('/settings/geocode-origin', async (c) => {
  requireAdmin(c);
  const b = await body(c, z.object({ postcode: z.string().max(10), houseNumber: z.string().max(10), addition: z.string().max(10).default('') }));
  if (!normalizePostcode(b.postcode)) throw badRequest('Ongeldige postcode.');
  try {
    const a = await lookupAddress(b.postcode, b.houseNumber, b.addition);
    if (!a) throw badRequest('Adres niet gevonden.');
    return c.json(a);
  } catch (e) {
    if (e instanceof GeocoderUnavailable) throw new HttpError(503, e.message, 'geocoder');
    throw e;
  }
});

// ───────────── E-mail ─────────────
app.get('/email/templates', async (c) => c.json({ templates: await q(`select * from email_templates order by is_marketing, name`), provider: emailProviderName() }));
app.put('/email/templates/:key', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ subject: z.string().trim().min(2).max(200), body: z.string().trim().min(5).max(10000), enabled: z.boolean(), config: z.record(z.string(), z.any()).default({}) }));
  const r = await one(`update email_templates set subject = $2, body = $3, enabled = $4, config = $5 where key = $1 returning *`,
    [c.req.param('key'), b.subject, b.body, b.enabled, JSON.stringify(b.config)]);
  if (!r) throw notFound();
  await audit(u.id, 'update', 'email_template', c.req.param('key'), { enabled: b.enabled });
  return c.json(r);
});
/** Example values for previews and test mails (so every template shows something realistic). */
async function sampleEmail(firstName = 'Sanne') {
  const site = env.siteUrl;
  const products = itemsTable([
    { name: 'Red Bull Energy Drink', unit_label: '250 ml', qty: 2, unit_price_cents: 189, line_total_cents: 378 },
    { name: "Tony's Chocolonely Melk Hazelnoot", unit_label: '180 g', qty: 1, unit_price_cents: 329, line_total_cents: 329 },
  ], [{ label: 'Producten', cents: 707 }, { label: 'Kortingscode NACHT10', cents: -71 }, { label: 'Statiegeld', cents: 30 }, { label: 'Bezorgkosten', cents: 199 }, { label: 'Totaal', cents: 865, bold: true }]);
  const info = infoTable([['Bestelnummer', 'ND2612-1042'], ['Besteld op', '18-12-2026 23:12'], ['Betaalstatus', 'Betaald (iDEAL)'], ['Bezorgadres', 'Damstraat 12, Amsterdam'], ['Verwachte bezorging', 'rond 23:45']]);
  const pay = infoTable([['Bestelnummer', 'ND2612-1042'], ['Betaald bedrag', euro(865)], ['Betaalmethode', 'iDEAL'], ['Datum', '18-12-2026 23:12'], ['Status', 'Betaling geslaagd']]);
  const vars: Record<string, string | number> = { naam: firstName, bestelnummer: 'ND2612-1042', totaal: euro(865), adres: 'Damstraat 12, Amsterdam', status: 'Onderweg', verwachte_tijd: '23:45',
    bezorgmoment: 'We verwachten rond **23:45** bij je te zijn.', volg_url: `${site}/bestelling/ND2612-1042`, punten: 40, saldo: 140, beloning: '€ 5 korting',
    account_url: `${site}/account/punten`, producten: '2× Cola 330 ml, 1× Chips paprika', mandje_url: `${site}/mandje`, winkel_url: `${site}/winkel`, code: '482913',
    ticketnummer: 512, onderwerp: 'Vraag over bestelling', categorie: 'bestelling', id_melding: '', extra: '', beheer_url: `${site}/beheer/support`,
    winkel: (await getSettings()).store.name, telefoon: '', site_url: site, bericht: 'Voorbeeldbericht', link: `${site}/account/verifieren?voorbeeld=1`,
    geldigheid: '1 uur', nieuw_email: 'nieuw@voorbeeld.nl', melding: 'Er is een nieuwe inlogmethode aan je account gekoppeld.',
    reden: '**Reden:** het product is helaas uitverkocht.', terugbetaling: `Je had al betaald. Het volledige bedrag van **${euro(865)}** storten we terug.`,
    bedrag: euro(865), betaalmethode: 'iDEAL', welkomst_zin: 'Als welkomstcadeau staan er al **25 spaarpunten** op je account.', beloning_zin: ', bijvoorbeeld € 5 korting voor 100 punten' };
  const raw = { producten_tabel: products.html, producten_tabel__text: products.text, bestelinfo: info.html, bestelinfo__text: info.text, betaalinfo: pay.html, betaalinfo__text: pay.text };
  return { vars, raw };
}
app.post('/email/templates/:key/preview', async (c) => {
  const b = await body(c, z.object({ subject: z.string().max(200), body: z.string().max(10000) }));
  const { vars, raw } = await sampleEmail();
  const { html } = renderBody(b.body.replaceAll('{{site_url}}', env.siteUrl), vars, raw);
  return c.json({ subject: b.subject.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(vars[k] ?? '')), html: await wrapLayout(html, { unsubscribeUrl: '#' }) });
});
app.post('/email/templates/:key/test', async (c) => {
  const u = requireAdmin(c);
  const t = await one<any>(`select key from email_templates where key = $1`, [c.req.param('key')]);
  if (!t) throw notFound();
  const { vars, raw } = await sampleEmail(u.name.split(' ')[0] || 'test');
  // Test mails go only to the signed-in admin's own address. Auth templates get a dummy link (it does nothing).
  const m = await queueEmail({ templateKey: t.key, to: u.email, vars, rawVars: raw, force: true });
  // Marketing templates are never sent without consent, also not as a test to a staff address.
  await sendSoon([m?.id]);
  const r = m ? await one<any>(`select status, error from email_logs where id = $1`, [m.id]) : null;
  return c.json({ ok: true, to: u.email, status: r?.status ?? null, error: r?.error ?? null });
});
// ───── E-mailbeheer ─────
// Messages are listed WITHOUT secure_content (the one-time links of auth e-mails are never shown to staff).
const MSG_COLS = `m.id, m.template_key, m.to_email, m.subject, m.status, m.error, m.attempts, m.created_at, m.sent_at, m.delivered_at,
  m.last_event, m.last_event_at, m.provider_message_id, m.customer_id, m.order_id, m.resent_from, o.number as order_number, t.name as template_name`;
const SENT_STATUSES = `('sent','delivered','bounced','complained')`;

app.get('/email/overview', async (c) => {
  const days = Math.min(Math.max(Number(c.req.query('days') ?? 30) || 30, 1), 400);
  const counts = (await one<any>(
    `select count(*) filter (where status in ${SENT_STATUSES})::int sent,
            count(*) filter (where status = 'delivered')::int delivered,
            count(*) filter (where status = 'failed')::int failed,
            count(*) filter (where status = 'bounced')::int bounced,
            count(*) filter (where status = 'complained')::int complained,
            count(*) filter (where status in ('queued','sending'))::int pending,
            count(*) filter (where status = 'logged')::int logged,
            count(*) filter (where status = 'skipped')::int skipped
       from email_logs where created_at > now() - make_interval(days => $1)`, [days]))!;
  const byType = await q(`select m.template_key, coalesce(t.name, m.template_key) as name, count(*)::int n,
                                 count(*) filter (where m.status in ('failed','bounced','complained'))::int problems
                            from email_logs m left join email_templates t on t.key = m.template_key
                           where m.created_at > now() - make_interval(days => $1) group by 1, 2 order by n desc`, [days]);
  const recent = await q(`select ${MSG_COLS} from email_logs m left join orders o on o.id = m.order_id left join email_templates t on t.key = m.template_key
                           order by m.created_at desc limit 12`);
  const health = (await one<any>(
    `select (select max(received_at) from email_webhook_events) as last_webhook,
            (select max(created_at) from email_logs where left(template_key, 5) = 'auth_') as last_auth_mail,
            (select count(*)::int from email_logs where status = 'queued' and send_after < now() - interval '5 minutes') as stuck`))!;
  return c.json({ days, counts, byType, recent, setup: {
    provider: emailProviderName(), from: env.emailFrom, replyTo: env.emailReplyTo || null,
    webhookSecret: !!env.resendWebhookSecret, hookSecret: !!env.sendEmailHookSecret,
    lastWebhook: health.last_webhook, lastAuthMail: health.last_auth_mail, stuckQueued: health.stuck,
    webhookUrl: `${functionsUrl()}/resend-webhook`, hookUrl: `${functionsUrl()}/auth-email`,
  } });
});
app.get('/email/messages', async (c) => {
  const qs = c.req.query();
  const params: unknown[] = [];
  const where = ['true'];
  if (qs.status === 'problem') where.push(`m.status in ('failed','bounced','complained')`);
  else if (qs.status === 'pending') where.push(`m.status in ('queued','sending')`);
  else if (qs.status) { params.push(qs.status); where.push(`m.status = $${params.length}`); }
  if (qs.template) { params.push(qs.template); where.push(`m.template_key = $${params.length}`); }
  if (qs.order) { params.push(qs.order); where.push(`(o.number = $${params.length} or m.order_id::text = $${params.length})`); }
  if (qs.customer) {
    params.push(qs.customer);
    where.push(`(m.customer_id::text = $${params.length} or (m.customer_id is null and lower(m.to_email) = (select lower(email) from customers where id::text = $${params.length})))`);
  }
  if (qs.q) { params.push(`%${qs.q.trim()}%`); where.push(`(m.to_email ilike $${params.length} or m.subject ilike $${params.length} or o.number ilike $${params.length})`); }
  const rows = await q(`select ${MSG_COLS} from email_logs m left join orders o on o.id = m.order_id left join email_templates t on t.key = m.template_key
                         where ${where.join(' and ')} order by m.created_at desc limit 200`, params);
  const counts = await q(`select status, count(*)::int n from email_logs where created_at > now() - interval '30 days' group by status`);
  return c.json({ messages: rows, counts, provider: emailProviderName() });
});
app.get('/email/messages/:id', async (c) => {
  const m = await one<any>(`select ${MSG_COLS}, m.html, m.text_body, cu.name as customer_name
                              from email_logs m left join orders o on o.id = m.order_id left join email_templates t on t.key = m.template_key
                              left join customers cu on cu.id = m.customer_id where m.id = $1`, [uuidParam(c)]);
  if (!m) throw notFound();
  const events = m.provider_message_id
    ? await q(`select type, received_at, payload from email_webhook_events where provider_message_id = $1 order by received_at`, [m.provider_message_id]) : [];
  const resends = await q(`select id, status, created_at from email_logs where resent_from = $1 order by created_at`, [m.id]);
  return c.json({ ...m, events, resends, canResend: !String(m.template_key ?? '').startsWith('auth_') && !!m.template_key });
});
app.post('/email/messages/:id/retry', async (c) => {
  requireAdmin(c);
  const id = uuidParam(c);
  const r = await one(`update email_logs set status = 'queued', send_after = now(), attempts = 0 where id = $1 and status = 'failed' and secure_content is null
                         and left(coalesce(template_key, ''), 5) <> 'auth_' returning id`, [id]);
  if (!r) throw conflict('Alleen mislukte berichten (geen inlog- of bevestigingsmails) kunnen opnieuw worden geprobeerd.');
  await sendSoon([id]);
  return c.json({ ok: true });
});
// Manual resend: a NEW message with the same content and recipient. Only an e-mail is sent: no status change, no
// points, no refund — the business action behind the original happened once and is not repeated. Auth e-mails cannot
// be resent (their link is single-use and not stored); the customer requests a new one on the website.
app.post('/email/messages/:id/resend', async (c) => {
  const u = requireAdmin(c);
  const m = await one<any>(`select * from email_logs where id = $1`, [uuidParam(c)]);
  if (!m) throw notFound();
  if (!m.template_key || m.template_key.startsWith('auth_')) {
    throw conflict('Inlog- en bevestigingsmails kun je niet opnieuw versturen: de link is eenmalig. Laat de klant op de website een nieuwe aanvragen.');
  }
  await rateLimit(`email-resend:${m.id}`, 3, 3600);
  const r = await queueEmail({ templateKey: m.template_key, to: m.to_email, customerId: m.customer_id, orderId: m.order_id,
    vars: m.vars ?? {}, rawVars: m.raw_vars ?? {}, force: true, resentFrom: m.id });
  if (!r) throw conflict('Het bericht kon niet opnieuw in de wachtrij worden gezet.');
  await sendSoon([r.id]);
  await audit(u.id, 'email.resend', 'email', m.id, { newId: r.id, template: m.template_key });
  const out = await one<any>(`select id, status, error from email_logs where id = $1`, [r.id]);
  return c.json(out);
});

// ───────────── Support ─────────────
app.get('/support', async (c) => {
  const st = c.req.query('status');
  const rows = await q(`select t.*, o.number as order_number, (select count(*)::int from support_messages m where m.ticket_id = t.id) as message_count,
                               (select body from support_messages m where m.ticket_id = t.id order by created_at desc limit 1) as last_message
                          from support_tickets t left join orders o on o.id = t.order_id
                         where ($1::text is null or t.status = $1) order by (t.status = 'gesloten'), t.updated_at desc limit 200`, [st || null]);
  return c.json({ tickets: rows });
});
app.get('/support/:id', async (c) => {
  const t = await one<any>(`select t.*, o.number as order_number from support_tickets t left join orders o on o.id = t.order_id where t.id = $1`, [uuidParam(c)]);
  if (!t) throw notFound();
  const messages = await q(`select m.*, p.full_name as staff_name from support_messages m left join profiles p on p.id = m.user_id and m.from_staff where ticket_id = $1 order by created_at, m.id`, [t.id]);
  return c.json({ ticket: t, messages });
});
app.post('/support/:id/reply', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ body: z.string().trim().min(2, 'Schrijf een antwoord.').max(5000), close: z.boolean().default(false) }));
  const t = await one<any>(`select * from support_tickets where id = $1`, [uuidParam(c)]);
  if (!t) throw notFound();
  const msg = await tx(async (db) => {
    const m = (await one<any>(`insert into support_messages (ticket_id, from_staff, user_id, body) values ($1,true,$2,$3) returning id`, [t.id, u.id, b.body], db))!;
    await db.query(`update support_tickets set status = $2 where id = $1`, [t.id, b.close ? 'gesloten' : 'in_behandeling']);
    if (t.customer_id) await logEvent(db, t.customer_id, 'support', `Antwoord verstuurd op klantvraag #${t.number}`, { ticketId: t.id });
    return m;
  });
  const e = await queueEmail({ templateKey: 'support_reply', to: t.email, customerId: t.customer_id, orderId: t.order_id,
    vars: { naam: t.name.split(' ')[0], ticketnummer: t.number, onderwerp: t.subject, bericht: b.body }, dedupeKey: `support_reply:${msg.id}`, force: true });
  await sendSoon([e?.id]);
  return c.json({ ok: true });
});
app.patch('/support/:id', async (c) => {
  requireStaff(c);
  const b = await body(c, z.object({ status: z.enum(['open', 'in_behandeling', 'gesloten']) }));
  const r = await one(`update support_tickets set status = $2 where id = $1 returning id`, [uuidParam(c), b.status]);
  if (!r) throw notFound();
  return c.json({ ok: true });
});

// ───────────── Staff accounts (Supabase Auth users + admin_users role) ─────────────
app.get('/staff', async (c) => {
  requireAdmin(c);
  const rows = await q(`select a.user_id as id, u.email, coalesce(p.full_name, '') as name, a.role, not a.active as disabled, a.created_at
                          from admin_users a join auth.users u on u.id = a.user_id left join profiles p on p.id = a.user_id order by a.created_at`);
  return c.json({ staff: rows });
});
app.post('/staff', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ name: z.string().trim().min(2, 'Vul een naam in.').max(120), email: zEmail, password: zPassword, role: z.enum(['staff', 'admin']) }));
  const existing = await one<any>(`select id from auth.users where lower(email) = lower($1)`, [b.email]);
  if (existing) {
    if (await one(`select 1 from admin_users where user_id = $1`, [existing.id])) throw conflict('Deze persoon is al medewerker.');
    throw conflict('Er bestaat al een klantaccount met dit e-mailadres. Gebruik een ander (werk)adres voor het medewerkersaccount.');
  }
  // email_confirm: the admin vouches for the address; app_metadata.staff stops the shop from creating a customer profile.
  const { data, error } = await adminAuth().createUser({ email: b.email, password: b.password, email_confirm: true,
    user_metadata: { name: b.name, full_name: b.name }, app_metadata: { staff: true } });
  if (error || !data.user) throw badRequest(error?.message?.includes('Password') ? 'Kies een sterker wachtwoord.' : 'Het account kon niet worden aangemaakt.');
  await q(`insert into admin_users (user_id, role, created_by) values ($1,$2,$3)`, [data.user.id, b.role, u.id]);
  await q(`update profiles set full_name = $2 where id = $1`, [data.user.id, b.name]);
  await audit(u.id, 'create', 'staff', data.user.id, { email: b.email, role: b.role });
  return c.json({ id: data.user.id, email: b.email, name: b.name, role: b.role }, 201);
});
app.patch('/staff/:id', async (c) => {
  const u = requireAdmin(c);
  const id = uuidParam(c);
  const b = await body(c, z.object({ role: z.enum(['staff', 'admin']).optional(), disabled: z.boolean().optional() }));
  if (id === u.id) throw badRequest('Je kunt je eigen rol of toegang niet wijzigen.');
  await tx(async (db) => {
    const r = await one(`update admin_users set role = coalesce($2, role), active = coalesce(not $3, active) where user_id = $1 returning user_id`, [id, b.role ?? null, b.disabled ?? null], db);
    if (!r) throw notFound();
    const admins = (await one<any>(`select count(*)::int n from admin_users where role = 'admin' and active`, [], db))!.n;
    if (admins < 1) throw conflict('Er moet minstens één actieve beheerder blijven.');
  });
  await audit(u.id, 'update', 'staff', id, b);
  return c.json({ ok: true });
});
app.get('/audit', async (c) => {
  requireAdmin(c);
  return c.json({ entries: await q(`select a.*, p.full_name as user_name from audit_logs a left join profiles p on p.id = a.user_id order by a.created_at desc limit 300`) });
});

export default serve(app);
