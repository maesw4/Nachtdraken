// payment-webhook — Mollie calls this (POST, form field "id") whenever a payment changes.
// Authenticity: Mollie webhooks are not signed. We therefore trust nothing in the request except the payment id,
// require that id to belong to one of our payments, and fetch the real status from Mollie's API with our secret key.
// Duplicates/replays are harmless: the payment row is locked and the order only moves forward once
// (awaiting_payment → new); e-mails and loyalty points use idempotency keys.
import { one, q } from '../_shared/db.ts';
import { createApp, serve } from '../_shared/http.ts';
import { syncPayment } from '../_shared/orders.ts';

const app = createApp('payment-webhook');

app.post('/', async (c) => {
  let id = '';
  try {
    const form = await c.req.parseBody();
    id = String(form['id'] ?? '');
  } catch { /* not a form post */ }
  if (!/^tr_[A-Za-z0-9]{5,40}$/.test(id)) return c.text('ignored', 200);
  const known = await one(`select 1 from payments where provider_payment_id = $1 and provider = 'mollie'`, [id]);
  if (!known) {
    await q(`insert into payment_webhook_events (provider, provider_payment_id, outcome) values ('mollie', $1, 'unknown_payment')`, [id]);
    return c.text('ok', 200); // reveal nothing; Mollie only needs a 2xx
  }
  try {
    const outcome = await syncPayment(id);
    await q(`insert into payment_webhook_events (provider, provider_payment_id, status_seen, outcome) values ('mollie', $1, (select status from payments where provider_payment_id = $1), $2)`, [id, outcome]);
    return c.text('ok', 200);
  } catch (e) {
    await q(`insert into payment_webhook_events (provider, provider_payment_id, outcome) values ('mollie', $1, 'error')`, [id]);
    console.error('[payment-webhook] processing failed:', (e as Error).message);
    return c.text('retry', 500);   // Mollie retries later
  }
});

export default serve(app);
