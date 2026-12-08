// Loyalty: thin wrappers around the database ledger functions (public.apply_points / reverse_points /
// award_order_points), which lock the account row and make every movement idempotent.
import { one, q, type Db } from './db.ts';
import { conflict, notFound } from './errors.ts';
import { euro } from './format.ts';

export type TxType = 'earn' | 'redeem' | 'redeem_reversal' | 'earn_reversal' | 'adjustment' | 'welcome';

export interface PointsMove {
  customerId: string; orderId?: string | null; redemptionId?: string | null; type: TxType; points: number;
  description: string; key: string; createdBy?: string | null; allowNegativeBalance?: boolean;
}

/** Applies a movement once. Returns false when this key was already applied (duplicate). */
export async function applyPoints(db: Db, m: PointsMove): Promise<boolean> {
  try {
    const r = await one<{ ok: boolean }>(`select apply_points($1,$2,$3,$4,$5,$6,$7,$8,$9) as ok`,
      [m.customerId, m.type, m.points, m.description, m.key, m.orderId ?? null, m.redemptionId ?? null, m.createdBy ?? null, !!m.allowNegativeBalance], db);
    return !!r?.ok;
  } catch (e: any) {
    if (e?.hint === 'insufficient_points' || /Onvoldoende spaarpunten/.test(e?.message ?? '')) throw conflict('Onvoldoende spaarpunten.', 'insufficient_points');
    throw e;
  }
}

export async function reversePoints(db: Db, originalKey: string, type: TxType, description: string, createdBy?: string | null) {
  return !!(await one<{ ok: boolean }>(`select reverse_points($1,$2,$3,$4) as ok`, [originalKey, type, description, createdBy ?? null], db))?.ok;
}

/** Credits the points of a paid order once (no-op for guests, cancelled orders or when already awarded). */
export async function awardOrderPoints(db: Db, orderId: string, actor?: string | null): Promise<number> {
  return (await one<{ n: number }>(`select award_order_points($1,$2) as n`, [orderId, actor ?? null], db))?.n ?? 0;
}

export async function balanceOf(db: Db, customerId: string): Promise<number> {
  return (await one<{ balance: number }>(`select balance from loyalty_accounts where customer_id = $1`, [customerId], db))?.balance ?? 0;
}

/** Points worth earning for a set of lines (used for previews). */
export function pointsFor(lines: { pointsEach: number; qty: number }[]) {
  return lines.reduce((a, l) => a + l.pointsEach * l.qty, 0);
}

/**
 * Redeem points for a reward: deducts the points and creates a personal single-use voucher (loyalty_redemptions).
 * One open voucher per customer at a time keeps things simple at checkout.
 */
export async function redeemReward(db: Db, customerId: string, rewardId: string, loyaltyEnabled: boolean) {
  if (!loyaltyEnabled) throw conflict('Het spaarprogramma is momenteel niet actief.');
  const r = await one<any>(`select * from loyalty_rewards where id = $1 and active`, [rewardId], db);
  if (!r) throw notFound('Deze beloning is niet meer beschikbaar.');
  await q(`select 1 from loyalty_accounts where customer_id = $1 for update`, [customerId], db);
  const open = await one<any>(`select id from loyalty_redemptions where customer_id = $1 and status in ('active','reserved') for update`, [customerId], db);
  if (open) throw conflict('Je hebt al een beloning klaarstaan. Gebruik die eerst of zet hem terug naar punten.', 'redemption_open');
  const bal = await balanceOf(db, customerId);
  if (bal < r.points_cost) throw conflict(`Je hebt ${r.points_cost} punten nodig, je hebt er ${bal}.`, 'insufficient_points');
  const red = (await one<any>(
    `insert into loyalty_redemptions (customer_id, reward_id, reward_name, points, discount_cents) values ($1,$2,$3,$4,$5) returning *`,
    [customerId, r.id, r.name, r.points_cost, r.discount_cents], db))!;
  await applyPoints(db, { customerId, redemptionId: red.id, type: 'redeem', points: -r.points_cost,
    description: `Ingewisseld: ${r.name} (${euro(r.discount_cents)} tegoed)`, key: `redeem:${red.id}` });
  return red;
}

/** Cancels an unused voucher and returns its points. */
export async function cancelRedemption(db: Db, customerId: string, redemptionId: string, reason = 'Beloning teruggezet naar punten') {
  const red = await one<any>(`select * from loyalty_redemptions where id = $1 and customer_id = $2 for update`, [redemptionId, customerId], db);
  if (!red) throw notFound('Deze beloning bestaat niet.');
  if (red.status !== 'active') throw conflict('Deze beloning is al gebruikt of hoort bij een bestelling die nog wordt betaald.');
  await db.query(`update loyalty_redemptions set status = 'cancelled' where id = $1`, [red.id]);
  await db.query(`update shopping_carts set redemption_id = null where redemption_id = $1`, [red.id]);
  await reversePoints(db, `redeem:${red.id}`, 'redeem_reversal', reason);
  return red;
}
