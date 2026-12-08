// CRM: customer resolution (guest vs registered), timeline events, segments.
// Linking guest orders to an account happens in the database (trigger on auth.users) once the e-mail is confirmed.
import { one, pool, q, type Db } from './db.ts';
import type { Settings } from './settings.ts';
import type { AuthUser } from './http.ts';

export async function logEvent(db: Db, customerId: string, type: string, summary: string, data: object = {}) {
  await q(`insert into customer_events (customer_id, type, summary, data) values ($1,$2,$3,$4)`, [customerId, type, summary, JSON.stringify(data)], db);
}

/** The CRM record of a signed-in user. Created on the fly for accounts that have none (e.g. staff who also shop). */
export async function ensureCustomerForUser(user: AuthUser, db: Db = pool): Promise<string> {
  const existing = await one<{ id: string }>(`select id from customers where user_id = $1`, [user.id], db);
  if (existing) return existing.id;
  const row = await one<{ id: string }>(
    `insert into customers (user_id, email, name, is_guest, email_verified) values ($1,$2,$3,false,$4)
     on conflict (user_id) do update set updated_at = now() returning id`, [user.id, user.email, user.name, user.emailVerified], db);
  await q(`insert into loyalty_accounts (customer_id) values ($1) on conflict do nothing`, [row!.id], db);
  return row!.id;
}

/**
 * Resolve the CRM customer for an order.
 * - Signed in → their registered profile.
 * - Guest → the guest profile for this e-mail (created if needed). Guest profiles are only merged into an account
 *   after the account holder confirmed that e-mail address (database trigger).
 */
export async function resolveOrderCustomer(c: Db, opts: { user: AuthUser | null; email: string; name: string; phone: string }) {
  if (opts.user) {
    const id = await ensureCustomerForUser(opts.user, c);
    const cu = (await one<any>(`select id, status from customers where id = $1 for update`, [id], c))!;
    await c.query(`update customers set phone = case when phone = '' then $2 else phone end where id = $1`, [id, opts.phone]);
    return { id, registered: true, status: cu.status as string };
  }
  const existing = await one<{ id: string; status: string }>(
    `select id, status from customers where user_id is null and merged_into is null and lower(email) = lower($1) for update`, [opts.email], c);
  if (existing) {
    await c.query(`update customers set name = $2, phone = $3 where id = $1`, [existing.id, opts.name, opts.phone]);
    return { id: existing.id, registered: false, status: existing.status };
  }
  const created = await one<{ id: string }>(
    `insert into customers (email, name, phone, is_guest) values (lower($1),$2,$3,true) returning id`, [opts.email.trim(), opts.name, opts.phone], c);
  await logEvent(c, created!.id, 'klant', 'Gastklant aangemaakt via bestelling');
  return { id: created!.id, registered: false, status: 'actief' };
}

export type Segment = 'nieuw' | 'terugkerend' | 'vip' | 'inactief' | 'grote_besteder' | 'geen_bestelling';

export function segmentsFor(stats: { order_count: number; total_spent_cents: number; last_order_at: string | Date | null; first_order_at: string | Date | null }, s: Settings, now = new Date()): Segment[] {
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

/** SQL filter on customer_stats (alias st) for a segment. Only integers from settings are inlined. */
export function segmentSql(seg: string, s: Settings): string | null {
  const n = (x: number) => Math.trunc(Number(x));
  switch (seg) {
    case 'nieuw': return `st.order_count > 0 and st.first_order_at > now() - interval '${n(s.crm.newDays)} days'`;
    case 'terugkerend': return `st.order_count >= 2`;
    case 'vip': return `(st.total_spent_cents >= ${n(s.crm.vipSpentCents)} or st.order_count >= ${n(s.crm.vipOrders)})`;
    case 'inactief': return `st.order_count > 0 and st.last_order_at < now() - interval '${n(s.crm.inactiveDays)} days'`;
    case 'grote_besteder': return `st.order_count > 0 and st.total_spent_cents / st.order_count >= ${n(s.crm.highSpendAovCents)}`;
    case 'geen_bestelling': return `st.order_count = 0`;
    default: return null;
  }
}
