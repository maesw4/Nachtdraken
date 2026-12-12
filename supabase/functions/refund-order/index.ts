// refund-order — (partial) refund of a paid order. Admins only. Points earned on the order are taken back pro rata
// (the full amount when everything is refunded); each refund has its own idempotency key in the points ledger.
//   POST /refund-order/:order   { amountCents, reason, restock? }   restock: the goods came back → items back into stock
// The x-idempotency-key header protects against double submission: the same key returns the first result.
import { z } from 'zod';
import { one } from '../_shared/db.ts';
import { conflict } from '../_shared/errors.ts';
import { audit, body, createApp, requireAdmin, serve } from '../_shared/http.ts';
import { orderEmailVars, refundOrder } from '../_shared/orders.ts';
import { orderIdFrom } from '../_shared/ids.ts';
import { queueEmail, sendSoon } from '../_shared/email.ts';
import { euro } from '../_shared/format.ts';

const app = createApp('refund-order');

app.post('/:order', async (c) => {
  const u = requireAdmin(c);
  const b = await body(c, z.object({ amountCents: z.number().int().min(1).max(10_000_000), reason: z.string().trim().min(3, 'Geef een reden op.').max(500), restock: z.boolean().default(false) }));
  const id = await orderIdFrom(c.req.param('order'));
  const key = (c.req.header('x-idempotency-key') ?? '').trim();
  if (key) {
    if (key.length < 8 || key.length > 100) throw conflict('Ongeldige idempotency key.');
    const prev = await one<any>(`select data from audit_logs where action = 'order.refund' and entity_id = $1 and data->>'idempotencyKey' = $2`, [id, key]);
    if (prev) return c.json({ refunded: prev.data.amountCents, pointsReversed: prev.data.pointsReversed, duplicate: true });
  }
  const r = await refundOrder(id, b.amountCents, b.reason, u.id, b.restock);
  await audit(u.id, 'order.refund', 'order', id, { amountCents: b.amountCents, reason: b.reason, pointsReversed: r.pointsReversed, restocked: r.restocked, idempotencyKey: key || null });
  // Customer e-mail (order_status template) — one per refund step, keyed on the running refunded total.
  const { order, vars, raw } = await orderEmailVars(id);
  const pay = await one<any>(`select refunded_cents from payments where order_id = $1 and status = 'paid' order by created_at desc limit 1`, [id]);
  const m = await queueEmail({ templateKey: 'order_status', to: order.contact_email, customerId: order.customer_id, orderId: id,
    vars: { ...vars, status: 'Terugbetaling', extra: `We hebben ${euro(b.amountCents)} teruggestort. Het bedrag staat meestal binnen 1–3 werkdagen op je rekening.` },
    rawVars: raw, dedupeKey: `refund:${id}:${pay?.refunded_cents ?? b.amountCents}` });
  sendSoon([m?.id]);
  return c.json(r);
});

export default serve(app);
