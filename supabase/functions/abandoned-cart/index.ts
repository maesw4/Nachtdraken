// abandoned-cart — reminder for carts left behind. Called by pg_cron (x-cron-secret) or by staff ("Nu uitvoeren").
//   POST /abandoned-cart
// Treated as direct marketing: only signed-in customers with marketing consent, one reminder per cart version,
// carts idle longer than the configured delay and younger than 3 days. See _shared/automations.ts.
import { createApp, requireCronOrStaff, serve } from '../_shared/http.ts';
import { runAbandonedCarts } from '../_shared/automations.ts';
import { processEmailQueue } from '../_shared/email.ts';

const app = createApp('abandoned-cart');

app.post('/', async (c) => {
  requireCronOrStaff(c);
  const r = await runAbandonedCarts();
  const sent = r.queued ? await processEmailQueue(Math.min(r.queued, 50)) : { processed: 0, sent: 0 };
  return c.json({ ...r, sent: sent.sent });
});

export default serve(app);
