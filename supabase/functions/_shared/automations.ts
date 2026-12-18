// Scheduled jobs: abandoned carts, reactivation, birthdays, unpaid-order expiry, cleanup.
// Marketing e-mails only go to customers who gave consent (checked again when sending) — see email.ts.
import { one, q } from './db.ts';
import { env } from './env.ts';
import { amsterdamParts } from './format.ts';
import { queueEmail } from './email.ts';
import { getSettings } from './settings.ts';

/**
 * Abandoned-cart reminders. Legally this is direct marketing: only for signed-in customers who opted in to
 * marketing e-mail (checked in queueEmail and again at sending), at most one reminder per cart version,
 * and only for carts idle longer than the configured delay but younger than 3 days.
 */
export async function runAbandonedCarts() {
  const s = await getSettings();
  const auto = await one<any>(`select enabled from email_automations where key = 'abandoned_cart'`);
  const t = await one<any>(`select enabled from email_templates where key = 'abandoned_cart'`);
  if (!auto?.enabled || !t?.enabled) return { eligible: 0, queued: 0 };
  const carts = await q<any>(
    `select ca.id, ca.customer_id, ca.updated_at, cu.email, cu.name
       from shopping_carts ca join customers cu on cu.id = ca.customer_id
      where ca.converted_order_id is null and ca.abandoned_email_at is null
        and ca.updated_at < now() - make_interval(hours => $1) and ca.updated_at > now() - interval '3 days'
        and cu.user_id is not null and cu.marketing_consent and cu.status = 'actief'
        and exists (select 1 from cart_items ci where ci.cart_id = ca.id)`, [s.automations.abandonedCartHours]);
  let queued = 0;
  for (const c of carts) {
    const items = await q<any>(`select p.name, ci.qty from cart_items ci join products p on p.id = ci.product_id where ci.cart_id = $1`, [c.id]);
    const r = await queueEmail({
      templateKey: 'abandoned_cart', to: c.email, customerId: c.customer_id,
      vars: { naam: (c.name || '').split(' ')[0] || 'daar', producten: items.map((i) => `${i.qty}× ${i.name}`).join(', '), mandje_url: `${env.siteUrl}/mandje` },
      dedupeKey: `abandoned:${c.id}:${new Date(c.updated_at).toISOString()}`,
    });
    if (r?.status === 'queued') queued++;
    await q(`update shopping_carts set abandoned_email_at = now() where id = $1`, [c.id]);
  }
  await q(`update email_automations set last_run_at = now() where key = 'abandoned_cart'`);
  return { eligible: carts.length, queued };
}

export async function runReactivation() {
  const s = await getSettings();
  const auto = await one<any>(`select enabled from email_automations where key = 'reactivation'`);
  if (!auto?.enabled) return 0;
  const rows = await q<any>(
    `select c.id, c.email, c.name, st.last_order_at from customers c join customer_stats st on st.customer_id = c.id
      where c.merged_into is null and c.marketing_consent and c.status = 'actief' and st.order_count > 0
        and st.last_order_at < now() - make_interval(days => $1)
        and not exists (select 1 from email_logs m where m.customer_id = c.id and m.template_key = 'reactivation' and m.created_at > now() - interval '90 days')`,
    [s.automations.reactivationDays]);
  for (const c of rows) {
    await queueEmail({ templateKey: 'reactivation', to: c.email, customerId: c.id,
      vars: { naam: (c.name || '').split(' ')[0] || 'daar', winkel_url: `${env.siteUrl}/winkel` },
      dedupeKey: `reactivation:${c.id}:${new Date(c.last_order_at).toISOString().slice(0, 10)}` });
  }
  await q(`update email_automations set last_run_at = now() where key = 'reactivation'`);
  return rows.length;
}

export async function runBirthdays() {
  const s = await getSettings();
  if (!s.automations.birthdayEnabled) return 0;
  const { ymd } = amsterdamParts();
  const rows = await q<any>(
    `select id, email, name from customers where merged_into is null and user_id is not null and marketing_consent and status = 'actief'
       and birth_date is not null and to_char(birth_date, 'MM-DD') = $1`, [ymd.slice(5)]);
  const tpl = await one<any>(`select config from email_templates where key = 'birthday'`);
  for (const c of rows) {
    await queueEmail({ templateKey: 'birthday', to: c.email, customerId: c.id,
      vars: { naam: (c.name || '').split(' ')[0] || 'jarige', code: tpl?.config?.code ?? '', winkel_url: `${env.siteUrl}/winkel` },
      dedupeKey: `birthday:${c.id}:${ymd.slice(0, 4)}` });
  }
  await q(`update email_automations set last_run_at = now() where key = 'birthday'`);
  return rows.length;
}

export async function cleanup() {
  await q(`delete from rate_limits where created_at < now() - interval '1 day'`);
  await q(`delete from shopping_carts where updated_at < now() - interval '60 days' and converted_order_id is null`);
  await q(`delete from payment_webhook_events where received_at < now() - interval '180 days'`);
  await q(`delete from email_webhook_events where received_at < now() - interval '90 days'`);
  // Safety net: an auth e-mail's one-time link is never kept longer than a day, whatever happened to the message.
  await q(`update email_logs set secure_content = null where secure_content is not null and created_at < now() - interval '1 day'`);
  // Analytics retention: anonymous sessions/events are kept 13 months (see privacy statement). The order → analytics
  // session link is only kept until the payment outcome; drop leftovers of orders that never got one.
  await q(`delete from analytics_sessions where started_at < now() - interval '13 months'`);
  await q(`update orders set analytics_session = null where analytics_session is not null and created_at < now() - interval '2 days'`);
}
