// send-order-confirmation — (re)sends the order + payment confirmation. These e-mails are queued automatically when a
// payment is confirmed (payment-webhook); this function lets staff resend them, e.g. after a customer reports they
// did not receive it.
//   POST /send-order-confirmation   { order, resend?: boolean }
// Without resend the dedupe key makes the call idempotent (nothing is sent twice). With resend a new copy is queued.
import { z } from 'zod';
import { one } from '../_shared/db.ts';
import { conflict } from '../_shared/errors.ts';
import { audit, body, createApp, requireStaff, serve } from '../_shared/http.ts';
import { orderEmailVars, queueOrderConfirmation } from '../_shared/orders.ts';
import { queueEmail, sendSoon } from '../_shared/email.ts';
import { orderIdFrom } from '../_shared/ids.ts';

const app = createApp('send-order-confirmation');

app.post('/', async (c) => {
  const u = requireStaff(c);
  const b = await body(c, z.object({ order: z.string().min(4).max(40), resend: z.boolean().default(false) }));
  const id = await orderIdFrom(b.order);
  const o = (await one<any>(`select payment_status from orders where id = $1`, [id]))!;
  if (!['paid', 'partially_refunded', 'refunded'].includes(o.payment_status)) throw conflict('Een orderbevestiging wordt pas verstuurd als de betaling binnen is.');
  let ids: (string | undefined)[];
  if (b.resend) {
    const { order, vars, raw } = await orderEmailVars(id);
    const r = await queueEmail({ templateKey: 'order_confirmation', to: order.contact_email, customerId: order.customer_id, orderId: id, vars, rawVars: raw,
      dedupeKey: `order_confirmation:${id}:resend:${Date.now()}`, force: true });
    ids = [r?.id];
    await audit(u.id, 'email.resend_confirmation', 'order', id, {});
  } else {
    ids = await queueOrderConfirmation(id);
  }
  await sendSoon(ids);
  const sent = await one<any>(`select status, error from email_logs where id = $1`, [ids.find(Boolean) ?? null]);
  return c.json({ queued: ids.filter(Boolean).length, status: sent?.status ?? 'al verstuurd', error: sent?.error ?? null });
});

export default serve(app);
