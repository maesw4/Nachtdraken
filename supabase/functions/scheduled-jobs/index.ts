// scheduled-jobs — background work, run by pg_cron (see supabase/cron.sql) with the x-cron-secret header.
//   POST /scheduled-jobs?job=emails        send queued e-mails (every minute)
//   POST /scheduled-jobs?job=expire        expire orders that were never paid, release stock + vouchers (every 5 min)
//   POST /scheduled-jobs?job=daily         reactivation + birthday e-mails, cleanup (once a day)
// Staff can trigger a job by hand from the beheerpaneel (same endpoint, signed in).
import { badRequest } from '../_shared/errors.ts';
import { createApp, requireCronOrStaff, serve } from '../_shared/http.ts';
import { processEmailQueue } from '../_shared/email.ts';
import { expireStaleOrders } from '../_shared/orders.ts';
import { cleanup, runBirthdays, runReactivation } from '../_shared/automations.ts';

const app = createApp('scheduled-jobs');

app.post('/', async (c) => {
  requireCronOrStaff(c);
  const job = c.req.query('job');
  switch (job) {
    case 'emails': return c.json({ job, ...(await processEmailQueue(50)) });
    case 'expire': return c.json({ job, expired: await expireStaleOrders() });
    case 'daily': {
      const reactivation = await runReactivation();
      const birthdays = await runBirthdays();
      await cleanup();
      return c.json({ job, reactivation, birthdays });
    }
    default: throw badRequest('Onbekende taak. Gebruik job=emails, expire of daily.');
  }
});

export default serve(app);
