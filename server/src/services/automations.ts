// Background jobs: e-mail outbox, abandoned carts, reactivation, birthdays, unpaid-order expiry, cleanup.
import { one, q } from '../db.js';
import { env } from '../env.js';
import { amsterdamParts } from '../lib/format.js';
import { processEmailQueue, queueEmail } from './email.js';
import { expireStaleOrders } from './orders.js';
import { getSettings } from './settings.js';

export async function runAbandonedCarts() {
  const s = await getSettings();
  const t = await one<any>(`SELECT enabled FROM email_templates WHERE key = 'abandoned_cart'`);
  if (!t?.enabled) return 0;
  const carts = await q<any>(
    `SELECT ca.id, ca.customer_id, coalesce(cu.email, ca.email) AS email, cu.name
       FROM carts ca LEFT JOIN customers cu ON cu.id = ca.customer_id
      WHERE ca.converted_order_id IS NULL AND ca.abandoned_email_at IS NULL
        AND ca.updated_at < now() - ($1 || ' hours')::interval AND ca.updated_at > now() - interval '3 days'
        AND ca.customer_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM cart_items ci WHERE ci.cart_id = ca.id)`, [String(s.automations.abandonedCartHours)]);
  for (const c of carts) {
    const items = await q<any>(`SELECT p.name, ci.qty FROM cart_items ci JOIN products p ON p.id = ci.product_id WHERE ci.cart_id = $1`, [c.id]);
    await queueEmail({
      templateKey: 'abandoned_cart', to: c.email, customerId: c.customer_id,
      vars: { naam: (c.name || '').split(' ')[0] || 'daar', producten: items.map((i) => `${i.qty}× ${i.name}`).join(', '), mandje_url: `${env.publicUrl}/mandje` },
      dedupeKey: `abandoned:${c.id}:${c.updated_at ?? ''}`,
    });
    await q(`UPDATE carts SET abandoned_email_at = now() WHERE id = $1`, [c.id]);
  }
  return carts.length;
}

export async function runReactivation() {
  const s = await getSettings();
  const rows = await q<any>(
    `SELECT c.id, c.email, c.name, st.last_order_at FROM customers c JOIN customer_stats st ON st.customer_id = c.id
      WHERE c.merged_into IS NULL AND c.marketing_consent AND st.order_count > 0
        AND st.last_order_at < now() - ($1 || ' days')::interval
        AND NOT EXISTS (SELECT 1 FROM email_messages m WHERE m.customer_id = c.id AND m.template_key = 'reactivation' AND m.created_at > now() - interval '90 days')`,
    [String(s.automations.reactivationDays)]);
  for (const c of rows) {
    await queueEmail({ templateKey: 'reactivation', to: c.email, customerId: c.id,
      vars: { naam: (c.name || '').split(' ')[0] || 'daar', winkel_url: `${env.publicUrl}/winkel` },
      dedupeKey: `reactivation:${c.id}:${new Date(c.last_order_at).toISOString().slice(0, 10)}` });
  }
  return rows.length;
}

export async function runBirthdays() {
  const s = await getSettings();
  if (!s.automations.birthdayEnabled) return 0;
  const { ymd } = amsterdamParts();
  const md = ymd.slice(5);
  const rows = await q<any>(
    `SELECT id, email, name FROM customers WHERE merged_into IS NULL AND user_id IS NOT NULL AND marketing_consent
       AND birth_date IS NOT NULL AND to_char(birth_date, 'MM-DD') = $1`, [md]);
  const tpl = await one<any>(`SELECT config FROM email_templates WHERE key = 'birthday'`);
  for (const c of rows) {
    await queueEmail({ templateKey: 'birthday', to: c.email, customerId: c.id,
      vars: { naam: (c.name || '').split(' ')[0] || 'jarige', code: tpl?.config?.code ?? '', winkel_url: `${env.publicUrl}/winkel` },
      dedupeKey: `birthday:${c.id}:${ymd.slice(0, 4)}` });
  }
  return rows.length;
}

export async function cleanup() {
  await q(`DELETE FROM sessions WHERE expires_at < now()`);
  await q(`DELETE FROM rate_limits WHERE created_at < now() - interval '1 day'`);
  await q(`DELETE FROM login_attempts WHERE created_at < now() - interval '1 day'`);
  await q(`DELETE FROM carts WHERE updated_at < now() - interval '60 days' AND converted_order_id IS NULL`);
}

let timers: NodeJS.Timeout[] = [];
export function startWorkers() {
  const safe = (name: string, fn: () => Promise<unknown>) => async () => {
    try { await fn(); } catch (e) { console.error(`[job ${name}]`, e); }
  };
  timers.push(setInterval(safe('email', () => processEmailQueue()), 5_000));
  timers.push(setInterval(safe('expire', expireStaleOrders), 60_000));
  timers.push(setInterval(safe('abandoned', runAbandonedCarts), 5 * 60_000));
  timers.push(setInterval(safe('reactivation', runReactivation), 6 * 3600_000));
  timers.push(setInterval(safe('birthday', runBirthdays), 3600_000));
  timers.push(setInterval(safe('cleanup', cleanup), 3600_000));
}
export function stopWorkers() { timers.forEach(clearInterval); timers = []; }
