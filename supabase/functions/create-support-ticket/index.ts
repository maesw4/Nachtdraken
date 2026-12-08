// create-support-ticket — contact form / customer question. Works for guests and signed-in customers.
//   POST /create-support-ticket  { name, email, phone?, orderNumber?, category, subject, message }
// The customer gets a confirmation (support_received); the shop gets an internal alert (support_staff_alert) at the
// e-mail address from Winkelgegevens. An order is only linked when its e-mail matches, so nobody can attach a
// message to someone else's order.
import { z } from 'zod';
import { one, tx } from '../_shared/db.ts';
import { body, clientIp, createApp, rateLimit, serve, zEmail } from '../_shared/http.ts';
import { logEvent } from '../_shared/crm.ts';
import { queueEmail, sendSoon } from '../_shared/email.ts';
import { getSettings } from '../_shared/settings.ts';
import { env } from '../_shared/env.ts';

const app = createApp('create-support-ticket');

const schema = z.object({
  name: z.string().trim().min(2, 'Vul je naam in.').max(120), email: zEmail, phone: z.string().trim().max(30).default(''),
  orderNumber: z.string().trim().max(30).default(''),
  category: z.enum(['bestelling', 'bezorging', 'betaling', 'spaarpunten', 'account', 'algemeen']).default('algemeen'),
  subject: z.string().trim().min(3, 'Vul een onderwerp in.').max(150),
  message: z.string().trim().min(10, 'Je bericht is te kort.').max(4000),
  // Honeypot: real visitors never fill this hidden field.
  website: z.string().max(0).optional().or(z.literal('')),
});

app.post('/', async (c) => {
  await rateLimit(`contact:${clientIp(c)}`, 5, 3600);
  const b = await body(c, schema);
  const user = c.get('user');
  const t = await tx(async (db) => {
    let customerId: string | null = null, orderId: string | null = null;
    if (user) customerId = (await one<any>(`select id from customers where user_id = $1`, [user.id], db))?.id ?? null;
    if (b.orderNumber) {
      const o = await one<any>(`select id, customer_id from orders where number = $1 and lower(contact_email) = lower($2)`, [b.orderNumber.toUpperCase(), b.email], db);
      if (o) { orderId = o.id; customerId = customerId ?? o.customer_id; }
    }
    if (!customerId) customerId = (await one<any>(`select id from customers where lower(email) = lower($1) and merged_into is null order by (user_id is not null) desc limit 1`, [b.email], db))?.id ?? null;
    const t = (await one<any>(`insert into support_tickets (customer_id, order_id, name, email, phone, category, subject) values ($1,$2,$3,$4,$5,$6,$7) returning id, number`,
      [customerId, orderId, b.name, b.email, b.phone, b.category, b.subject], db))!;
    await db.query(`insert into support_messages (ticket_id, user_id, body) values ($1,$2,$3)`, [t.id, user?.id ?? null, b.message]);
    if (customerId) await logEvent(db, customerId, 'support', `Klantvraag #${t.number}: ${b.subject}`, { ticketId: t.id });
    return { ...t, customerId, orderId };
  });
  const ids: (string | undefined)[] = [];
  ids.push((await queueEmail({ templateKey: 'support_received', to: b.email, customerId: t.customerId, orderId: t.orderId,
    vars: { naam: b.name.split(' ')[0]!, ticketnummer: t.number, onderwerp: b.subject }, dedupeKey: `support_received:${t.id}` }))?.id);
  const s = await getSettings();
  if (s.store.email) {
    ids.push((await queueEmail({ templateKey: 'support_staff_alert', to: s.store.email,
      vars: { naam: b.name, ticketnummer: t.number, onderwerp: b.subject, categorie: b.category, beheer_url: `${env.siteUrl}/beheer/support` },
      dedupeKey: `support_staff_alert:${t.id}` }))?.id);
  }
  sendSoon(ids);
  return c.json({ ok: true, ticketNumber: t.number }, 201);
});

export default serve(app);
