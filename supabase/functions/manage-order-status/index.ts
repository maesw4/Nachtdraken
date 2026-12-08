// manage-order-status — order handling by shop staff (role checked server-side from admin_users).
//   POST /manage-order-status/:order/status    { status, note? }   new → preparing → ready → out_for_delivery → delivered
//   POST /manage-order-status/:order/id-check  { result: 'gecontroleerd' | 'geweigerd' }   ID check at the door (18+)
//   POST /manage-order-status/:order/cancel    { reason }          full refund of paid orders, points returned / taken back
//   POST /manage-order-status/:order/notes     { body }            internal note (never shown to the customer)
// :order is the order id or order number. Every status change e-mails the customer (send-order-update template).
// Double clicks are harmless: a status can only move forward, and points/refunds use idempotency keys.
import { z } from 'zod';
import { q } from '../_shared/db.ts';
import { audit, body, createApp, requireStaff, serve } from '../_shared/http.ts';
import { cancelOrder, changeStatus, recordIdCheck } from '../_shared/orders.ts';
import { orderIdFrom } from '../_shared/ids.ts';

const app = createApp('manage-order-status');

app.post('/:order/status', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ status: z.enum(['preparing', 'ready', 'out_for_delivery', 'delivered']), note: z.string().trim().max(500).default('') }));
  const id = await orderIdFrom(c.req.param('order'));
  const r = await changeStatus(id, b.status, u.id, b.note);
  await audit(u.id, 'order.status', 'order', id, { status: b.status });
  return c.json({ ok: true, status: b.status, pointsEarned: r.earned });
});

app.post('/:order/id-check', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ result: z.enum(['gecontroleerd', 'geweigerd']) }));
  const id = await orderIdFrom(c.req.param('order'));
  const r = await recordIdCheck(id, b.result, u.id);
  await audit(u.id, 'order.id_check', 'order', id, { result: b.result, refunded: r.refunded });
  return c.json({ ok: true, ...r });
});

app.post('/:order/cancel', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ reason: z.string().trim().min(3, 'Geef een reden op.').max(500) }));
  const id = await orderIdFrom(c.req.param('order'));
  const r = await cancelOrder(id, b.reason, u.id);
  await audit(u.id, 'order.cancel', 'order', id, { reason: b.reason, refunded: r.refunded });
  return c.json({ ok: true, refunded: r.refunded });
});

app.post('/:order/notes', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ body: z.string().trim().min(1, 'Schrijf een notitie.').max(2000) }));
  const id = await orderIdFrom(c.req.param('order'));
  await q(`insert into order_notes (order_id, author_id, body) values ($1,$2,$3)`, [id, u.id, b.body]);
  return c.json({ ok: true }, 201);
});

export default serve(app);
