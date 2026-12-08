// send-order-update — status e-mail to the customer. Status changes made through manage-order-status already send
// these automatically (for the statuses chosen in the 'order_status' template settings); this function resends the
// update for the current status or sends a personal message about the order.
//   POST /send-order-update   { order, message? }
import { z } from 'zod';
import { one } from '../_shared/db.ts';
import { audit, body, createApp, requireStaff, serve } from '../_shared/http.ts';
import { orderEmailVars, STATUS_LABELS } from '../_shared/orders.ts';
import { queueEmail, sendSoon } from '../_shared/email.ts';
import { orderIdFrom } from '../_shared/ids.ts';

const app = createApp('send-order-update');

app.post('/', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ order: z.string().min(4).max(40), message: z.string().trim().max(1000).default('') }));
  const id = await orderIdFrom(b.order);
  const o = (await one<any>(`select status from orders where id = $1`, [id]))!;
  const { order, vars, raw } = await orderEmailVars(id);
  const r = await queueEmail({ templateKey: 'order_status', to: order.contact_email, customerId: order.customer_id, orderId: id,
    vars: { ...vars, status: STATUS_LABELS[o.status] ?? o.status, extra: b.message }, rawVars: raw,
    dedupeKey: `status-manual:${id}:${Date.now()}`, force: true });
  await sendSoon([r?.id]);
  await audit(u.id, 'email.order_update', 'order', id, { status: o.status });
  const m = r ? await one<any>(`select status, error from email_logs where id = $1`, [r.id]) : null;
  return c.json({ ok: true, status: m?.status ?? null, error: m?.error ?? null });
});

export default serve(app);
