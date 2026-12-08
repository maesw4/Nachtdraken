// test-payment — DEVELOPMENT/STAGING ONLY. Exists only when MOLLIE_API_KEY is empty AND ALLOW_TEST_PAYMENTS=true.
// Lets you choose the outcome of a test payment on the clearly labelled /testbetaling page.
//   GET  /test-payment/:id                 → payment summary
//   POST /test-payment/:id { outcome }     → paid | failed | canceled | expired
import { z } from 'zod';
import { one } from '../_shared/db.ts';
import { env } from '../_shared/env.ts';
import { conflict, notFound } from '../_shared/errors.ts';
import { body, createApp, serve } from '../_shared/http.ts';
import { applyPaymentStatus } from '../_shared/orders.ts';

const app = createApp('test-payment');

app.use('*', async (_c, next) => {
  if (!env.allowTestPayments) throw notFound();
  await next();
});

app.get('/:id', async (c) => {
  const p = await one<any>(`select p.provider_payment_id, p.status, p.amount_cents, o.number from payments p join orders o on o.id = p.order_id
                             where p.provider_payment_id = $1 and p.provider = 'test'`, [c.req.param('id')]);
  if (!p) throw notFound();
  return c.json(p);
});

app.post('/:id', async (c) => {
  const b = await body(c, z.object({ outcome: z.enum(['paid', 'failed', 'canceled', 'expired']) }));
  const id = c.req.param('id');
  const p = await one<any>(`select p.status, o.number from payments p join orders o on o.id = p.order_id where p.provider_payment_id = $1 and p.provider = 'test'`, [id]);
  if (!p) throw notFound();
  if (p.status !== 'open') throw conflict('Deze testbetaling is al afgerond.');
  const event = await applyPaymentStatus(id, b.outcome, 'test', { outcome: b.outcome });
  return c.json({ ok: true, event, number: p.number });
});

export default serve(app);
