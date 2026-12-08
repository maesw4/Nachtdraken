// CRM: customer resolution (guest vs registered), verified-email linking, timeline events, segments.
import type { PoolClient } from 'pg';
import { one, q, type Db, pool } from '../db.js';
import type { Settings } from './settings.js';

export async function logEvent(db: Db, customerId: string, type: string, summary: string, data: object = {}) {
  await q(`INSERT INTO customer_events (customer_id, type, summary, data) VALUES ($1,$2,$3,$4)`, [customerId, type, summary, JSON.stringify(data)], db);
}

/**
 * Resolve the CRM customer for an order.
 * - Logged in → their registered profile.
 * - Guest → the guest profile for this e-mail (created if needed). Guest profiles are never merged into a
 *   registered profile automatically: that only happens when the account holder verifies the e-mail address.
 */
export async function resolveOrderCustomer(c: PoolClient, opts: { userId?: string | null; email: string; name: string; phone: string }) {
  if (opts.userId) {
    const cu = await one<{ id: string }>(`SELECT id FROM customers WHERE user_id = $1`, [opts.userId], c);
    if (cu) {
      await c.query(`UPDATE customers SET phone = CASE WHEN phone = '' THEN $2 ELSE phone END, updated_at = now() WHERE id = $1`, [cu.id, opts.phone]);
      return { id: cu.id, registered: true };
    }
  }
  const existing = await one<{ id: string }>(
    `SELECT id FROM customers WHERE user_id IS NULL AND merged_into IS NULL AND lower(email) = lower($1) FOR UPDATE`, [opts.email], c);
  if (existing) {
    await c.query(`UPDATE customers SET name = $2, phone = $3, updated_at = now() WHERE id = $1`, [existing.id, opts.name, opts.phone]);
    return { id: existing.id, registered: false };
  }
  const created = await one<{ id: string }>(
    `INSERT INTO customers (email, name, phone, is_guest) VALUES ($1,$2,$3,true) RETURNING id`, [opts.email.trim(), opts.name, opts.phone], c);
  await logEvent(c, created!.id, 'klant', 'Gastklant aangemaakt via bestelling');
  return { id: created!.id, registered: false };
}

/** After e-mail verification: attach guest orders with the same (now verified) address to the account. */
export async function linkVerifiedGuestProfile(c: PoolClient, registeredCustomerId: string, email: string) {
  const guests = await q<{ id: string; marketing_consent: boolean }>(
    `SELECT id, marketing_consent FROM customers WHERE user_id IS NULL AND merged_into IS NULL AND lower(email) = lower($1) FOR UPDATE`, [email], c);
  for (const g of guests) {
    const moved = await c.query(`UPDATE orders SET customer_id = $1 WHERE customer_id = $2`, [registeredCustomerId, g.id]);
    await c.query(`UPDATE support_tickets SET customer_id = $1 WHERE customer_id = $2`, [registeredCustomerId, g.id]);
    await c.query(`UPDATE discount_redemptions SET customer_id = $1 WHERE customer_id = $2`, [registeredCustomerId, g.id]);
    await c.query(`UPDATE customer_notes SET customer_id = $1 WHERE customer_id = $2`, [registeredCustomerId, g.id]);
    await c.query(`UPDATE customers SET merged_into = $1, updated_at = now() WHERE id = $2`, [registeredCustomerId, g.id]);
    await logEvent(c, registeredCustomerId, 'klant', `Gastbestellingen gekoppeld na e-mailverificatie (${moved.rowCount} bestellingen)`, { guestId: g.id });
  }
  return guests.length;
}

export type Segment = 'nieuw' | 'terugkerend' | 'vip' | 'inactief' | 'grote_besteder' | 'geen_bestelling';

export function segmentsFor(stats: { order_count: number; total_spent_cents: number; last_order_at: string | null; first_order_at: string | null }, s: Settings, now = new Date()): Segment[] {
  const out: Segment[] = [];
  const day = 86400_000;
  if (!stats.order_count) return ['geen_bestelling'];
  const aov = stats.total_spent_cents / stats.order_count;
  if (stats.first_order_at && now.getTime() - new Date(stats.first_order_at).getTime() <= s.crm.newDays * day) out.push('nieuw');
  if (stats.order_count >= 2) out.push('terugkerend');
  if (stats.total_spent_cents >= s.crm.vipSpentCents || stats.order_count >= s.crm.vipOrders) out.push('vip');
  if (aov >= s.crm.highSpendAovCents) out.push('grote_besteder');
  if (stats.last_order_at && now.getTime() - new Date(stats.last_order_at).getTime() > s.crm.inactiveDays * day) out.push('inactief');
  return out;
}

/** SQL fragment that filters customer_stats (alias st) for a segment. Parameters: $s1..$s? are inlined numbers. */
export function segmentSql(seg: string, s: Settings): string | null {
  const n = (x: number) => Math.trunc(Number(x));
  switch (seg) {
    case 'nieuw': return `st.order_count > 0 AND st.first_order_at > now() - interval '${n(s.crm.newDays)} days'`;
    case 'terugkerend': return `st.order_count >= 2`;
    case 'vip': return `(st.total_spent_cents >= ${n(s.crm.vipSpentCents)} OR st.order_count >= ${n(s.crm.vipOrders)})`;
    case 'inactief': return `st.order_count > 0 AND st.last_order_at < now() - interval '${n(s.crm.inactiveDays)} days'`;
    case 'grote_besteder': return `st.order_count > 0 AND st.total_spent_cents / st.order_count >= ${n(s.crm.highSpendAovCents)}`;
    case 'geen_bestelling': return `st.order_count = 0`;
    default: return null;
  }
}

export async function customerIdForUser(userId: string, db: Db = pool) {
  return (await one<{ id: string }>(`SELECT id FROM customers WHERE user_id = $1`, [userId], db))?.id ?? null;
}
