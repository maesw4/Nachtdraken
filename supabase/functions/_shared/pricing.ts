// Single source of truth for prices, discounts, points and delivery fees. Prices always come from the database;
// nothing the browser sends about prices is ever used. Used for cart previews and — with row locks inside the
// order transaction — for creating the order.
import { one, pool, q, type Db } from './db.ts';
import { getSettings } from './settings.ts';
import { euro } from './format.ts';
import type { Zone } from './delivery.ts';

export interface ProductRow {
  id: string; slug: string; name: string; price_cents: number; promo_price_cents: number | null;
  promo_starts_at: string | Date | null; promo_ends_at: string | Date | null; deposit_cents: number; unit_label: string;
  points: number; image_url: string | null; stock: number | null; available: boolean; age_restricted: boolean;
  deleted_at: string | null; restriction: string | null; category_active: boolean | null; is_bundle: boolean;
}

export function promoActive(p: Pick<ProductRow, 'promo_price_cents' | 'promo_starts_at' | 'promo_ends_at' | 'price_cents'>, now = new Date()) {
  if (p.promo_price_cents == null || p.promo_price_cents >= p.price_cents) return false;
  if (p.promo_starts_at && new Date(p.promo_starts_at) > now) return false;
  if (p.promo_ends_at && new Date(p.promo_ends_at) <= now) return false;
  return true;
}
export const effectivePrice = (p: ProductRow, now = new Date()) => (promoActive(p, now) ? p.promo_price_cents! : p.price_cents);

export interface Line {
  productId: string; slug: string; name: string; imageUrl: string | null; unitLabel: string; qty: number;
  unitPriceCents: number; originalPriceCents: number; depositCents: number; lineTotalCents: number;
  pointsEach: number; ageRestricted: boolean; issue: string | null; maxQty: number | null;
}

export interface Totals {
  lines: Line[];
  itemsTotalCents: number; originalItemsTotalCents: number; productSavingsCents: number; depositTotalCents: number;
  code: { id: string; code: string; kind: string; description: string } | null; codeDiscountCents: number; codeError: string | null;
  reward: { id: string; redemptionId: string; name: string; pointsCost: number } | null; rewardDiscountCents: number; rewardError: string | null;
  deliveryFeeCents: number; freeDeliveryFromCents: number; amountToFreeDeliveryCents: number;
  minOrderCents: number; belowMinimum: boolean;
  totalCents: number; pointsToEarn: number; containsAgeRestricted: boolean; hasIssues: boolean;
}

export interface PriceInput {
  items: { productId: string; qty: number }[];
  customerId?: string | null;            // registered or guest profile (for code limits)
  email?: string | null;                 // first-order checks for guests
  registeredCustomerId?: string | null;  // only registered customers can use loyalty vouchers
  code?: string | null;
  redemptionId?: string | null;          // loyalty voucher (points already deducted when it was created)
  orderId?: string | null;               // when re-pricing for an existing order
  zone?: Zone | null;
  now?: Date;
  lock?: boolean;                        // SELECT … FOR UPDATE (order creation)
}

export async function loadProducts(ids: string[], db: Db = pool, lock = false): Promise<Map<string, ProductRow>> {
  if (!ids.length) return new Map();
  const rows = await q<ProductRow>(
    `select p.id, p.slug, p.name, p.price_cents, p.promo_price_cents, p.promo_starts_at, p.promo_ends_at, p.deposit_cents,
            p.unit_label, p.points, p.image_url, p.stock, p.available, p.age_restricted, p.deleted_at, p.is_bundle,
            c.restriction, c.active as category_active
       from products p left join product_categories c on c.id = p.category_id
      where p.id = any($1::uuid[]) ${lock ? 'for update of p' : ''}`, [ids], db);
  return new Map(rows.map((r) => [r.id, r]));
}

export async function priceCart(input: PriceInput, db: Db = pool): Promise<Totals> {
  const now = input.now ?? new Date();
  const s = await getSettings(db);
  const products = await loadProducts(input.items.map((i) => i.productId), db, input.lock);

  const lines: Line[] = [];
  for (const it of input.items) {
    const p = products.get(it.productId);
    if (!p) continue;
    const unit = effectivePrice(p, now);
    let issue: string | null = null;
    if (p.deleted_at || !p.available || p.category_active === false) issue = 'Dit product is momenteel niet beschikbaar.';
    else if (p.restriction === 'tobacco') issue = 'Tabak en e-sigaretten mogen in Nederland niet online worden verkocht.';
    else if (p.age_restricted && !s.legal.alcoholSalesEnabled) issue = 'Dit product is (nog) niet online te bestellen.';
    else if (p.stock != null && it.qty > p.stock) issue = p.stock <= 0 ? 'Uitverkocht.' : `Nog maar ${p.stock} op voorraad.`;
    lines.push({
      productId: p.id, slug: p.slug, name: p.name, imageUrl: p.image_url, unitLabel: p.unit_label, qty: it.qty,
      unitPriceCents: unit, originalPriceCents: p.price_cents, depositCents: p.deposit_cents,
      lineTotalCents: unit * it.qty, pointsEach: s.loyalty.enabled ? p.points : 0, ageRestricted: p.age_restricted,
      issue, maxQty: p.stock,
    });
  }
  const valid = lines.filter((l) => !l.issue);
  const itemsTotalCents = valid.reduce((a, l) => a + l.lineTotalCents, 0);
  const originalItemsTotalCents = valid.reduce((a, l) => a + l.originalPriceCents * l.qty, 0);
  const depositTotalCents = valid.reduce((a, l) => a + l.depositCents * l.qty, 0);
  const pointsToEarn = valid.reduce((a, l) => a + l.pointsEach * l.qty, 0);

  // ── Discount code ──
  let code: Totals['code'] = null, codeDiscountCents = 0, codeError: string | null = null, freeDelivery = false;
  if (input.code) {
    const dc = await one<any>(`select * from discount_codes where upper(code) = upper($1)`, [input.code.trim()], db);
    const used = dc ? (await one<{ n: number }>(`select count(*)::int n from discount_redemptions where code_id = $1 and not released and ($2::uuid is null or order_id <> $2)`, [dc.id, input.orderId ?? null], db))!.n : 0;
    if (!dc || !dc.active) codeError = 'Deze kortingscode bestaat niet of is niet meer geldig.';
    else if (dc.starts_at && new Date(dc.starts_at) > now) codeError = 'Deze kortingscode is nog niet geldig.';
    else if (dc.ends_at && new Date(dc.ends_at) <= now) codeError = 'Deze kortingscode is verlopen.';
    else if (dc.max_uses != null && used >= dc.max_uses) codeError = 'Deze kortingscode is al maximaal gebruikt.';
    else if (itemsTotalCents < dc.min_order_cents) codeError = `Deze code geldt vanaf een bestelling van ${euro(dc.min_order_cents)}.`;
    else {
      if (dc.max_uses_per_customer != null && input.customerId) {
        const mine = (await one<{ n: number }>(`select count(*)::int n from discount_redemptions where code_id = $1 and customer_id = $2 and not released`, [dc.id, input.customerId], db))!.n;
        if (mine >= dc.max_uses_per_customer) codeError = 'Je hebt deze kortingscode al gebruikt.';
      }
      if (!codeError && dc.first_order_only && (input.customerId || input.email)) {
        const prev = (await one<{ n: number }>(
          `select count(*)::int n from orders o join customers c on c.id = o.customer_id
            where o.payment_status in ('paid','partially_refunded','refunded') and (c.id = $1 or lower(c.email) = lower($2) or lower(o.contact_email) = lower($2))`,
          [input.customerId ?? null, input.email ?? ''], db))!.n;
        if (prev > 0) codeError = 'Deze kortingscode geldt alleen voor je eerste bestelling.';
      }
    }
    if (dc && !codeError) {
      code = { id: dc.id, code: dc.code, kind: dc.kind, description: dc.description };
      if (dc.kind === 'percent') codeDiscountCents = Math.round((itemsTotalCents * Math.min(dc.value, 100)) / 100);
      else if (dc.kind === 'fixed') codeDiscountCents = Math.min(dc.value, itemsTotalCents);
      else freeDelivery = true;
    }
  }

  // ── Loyalty voucher ──
  let reward: Totals['reward'] = null, rewardDiscountCents = 0, rewardError: string | null = null;
  if (input.redemptionId) {
    const r = await one<any>(`select * from loyalty_redemptions where id = $1`, [input.redemptionId], db);
    if (!s.loyalty.enabled) rewardError = 'Het spaarprogramma is momenteel niet actief.';
    else if (!input.registeredCustomerId) rewardError = 'Log in om je spaarpunten te gebruiken.';
    else if (!r || r.customer_id !== input.registeredCustomerId) rewardError = 'Deze beloning is niet (meer) beschikbaar.';
    else if (!(r.status === 'active' || (r.status === 'reserved' && input.orderId && r.order_id === input.orderId))) rewardError = 'Deze beloning is al gebruikt.';
    else if (itemsTotalCents - codeDiscountCents <= 0) rewardError = 'Voeg eerst producten toe om je beloning te gebruiken.';
    else {
      reward = { id: r.reward_id, redemptionId: r.id, name: r.reward_name, pointsCost: r.points };
      rewardDiscountCents = Math.min(r.discount_cents, itemsTotalCents - codeDiscountCents);
    }
  }

  // ── Delivery ──
  const zone = input.zone ?? null;
  const freeDeliveryFromCents = s.delivery.freeDeliveryFromCents;
  const qualifiesFree = freeDeliveryFromCents > 0 && itemsTotalCents >= freeDeliveryFromCents;
  const baseFee = zone ? zone.fee_cents : (await one<{ fee: number }>(`select min(fee_cents)::int fee from delivery_zones where active`, [], db))?.fee ?? 0;
  const deliveryFeeCents = freeDelivery || qualifiesFree || valid.length === 0 ? 0 : baseFee;
  const amountToFreeDeliveryCents = freeDeliveryFromCents > 0 ? Math.max(0, freeDeliveryFromCents - itemsTotalCents) : 0;
  const minOrderCents = zone ? zone.min_order_cents
    : (await one<{ m: number }>(`select min(min_order_cents)::int m from delivery_zones where active`, [], db))?.m ?? 0;
  const belowMinimum = itemsTotalCents < minOrderCents;

  const totalCents = Math.max(0, itemsTotalCents - codeDiscountCents - rewardDiscountCents + depositTotalCents + deliveryFeeCents);

  return {
    lines, itemsTotalCents, originalItemsTotalCents, productSavingsCents: originalItemsTotalCents - itemsTotalCents,
    depositTotalCents, code, codeDiscountCents, codeError, reward, rewardDiscountCents, rewardError,
    deliveryFeeCents, freeDeliveryFromCents, amountToFreeDeliveryCents, minOrderCents, belowMinimum,
    totalCents, pointsToEarn, containsAgeRestricted: valid.some((l) => l.ageRestricted),
    hasIssues: lines.some((l) => !!l.issue),
  };
}
