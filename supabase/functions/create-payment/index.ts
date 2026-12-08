// create-payment — (re)start the payment of an unpaid order, e.g. when the customer closed the bank page.
// Only the order's owner may do this: signed in, or with the guest access token from the tracking link.
//   POST /create-payment { number, token? } → { checkoutUrl }
import { z } from 'zod';
import { one } from '../_shared/db.ts';
import { conflict, HttpError, notFound } from '../_shared/errors.ts';
import { body, clientIp, createApp, rateLimit, serve } from '../_shared/http.ts';
import { findOrderForViewer, startPayment } from '../_shared/orders.ts';
import { activeProvider } from '../_shared/payments.ts';

const app = createApp('create-payment');

app.post('/', async (c) => {
  await rateLimit(`pay:${clientIp(c)}`, 20, 600);
  const b = await body(c, z.object({ number: z.string().trim().max(30), token: z.string().max(100).nullable().default(null) }));
  if (!activeProvider()) throw new HttpError(503, 'Online betalen is tijdelijk niet beschikbaar.', 'no_payment_provider');
  const o = await findOrderForViewer(b.number, { user: c.get('user'), token: b.token });
  if (!o) throw notFound('We kunnen deze bestelling niet vinden.');
  if (o.status !== 'awaiting_payment') throw conflict('Deze bestelling hoeft niet (meer) betaald te worden.');
  const open = await one<any>(`select checkout_url from payments where order_id = $1 and status = 'open' and created_at > now() - interval '15 minutes'
                                order by created_at desc limit 1`, [o.id]);
  if (open?.checkout_url) return c.json({ checkoutUrl: open.checkout_url });
  const pay = await startPayment(o, b.token);
  return c.json({ checkoutUrl: pay.checkoutUrl });
});

export default serve(app);
