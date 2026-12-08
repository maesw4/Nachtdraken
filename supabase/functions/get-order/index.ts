// get-order — order status page. Visible to: the signed-in owner, staff, or a guest who has the access token from
// the payment redirect or who confirms the order's e-mail address (rate limited).
//   GET /get-order/:number?t=<token>&email=<address>&betaald=1
// There is no live driver tracking: the page shows the status updates entered by the shop (liveTracking: false).
import { one, q } from '../_shared/db.ts';
import { badRequest, notFound } from '../_shared/errors.ts';
import { clientIp, createApp, rateLimit, serve } from '../_shared/http.ts';
import { findOrderForViewer, STATUS_LABELS, syncPayment } from '../_shared/orders.ts';
import { getSettings } from '../_shared/settings.ts';

const app = createApp('get-order');

app.get('/:number', async (c) => {
  const number = c.req.param('number');
  if (!/^[A-Za-z0-9-]{4,30}$/.test(number)) throw badRequest('Ongeldig bestelnummer.');
  const token = c.req.query('t') || null;
  const email = c.req.query('email') || null;
  if (email) await rateLimit(`order-email:${clientIp(c)}`, 10, 900);
  const o = await findOrderForViewer(number, { user: c.get('user'), token, email });
  if (!o) throw notFound(email ? 'Bestelnummer en e-mailadres horen niet bij elkaar.' : 'We kunnen deze bestelling niet vinden.');

  // Returning from the payment page: ask the provider directly (the webhook may not have arrived yet).
  if (o.status === 'awaiting_payment' && c.req.query('betaald')) {
    const pay = await one<any>(`select provider, provider_payment_id from payments where order_id = $1 order by created_at desc limit 1`, [o.id]);
    if (pay?.provider === 'mollie') { try { await syncPayment(pay.provider_payment_id); } catch (e) { console.error('[get-order] sync failed:', (e as Error).message); } }
  }
  const f = (await one<any>(`select * from orders where id = $1`, [o.id]))!;
  const items = await q(`select name, unit_label, qty, unit_price_cents, original_price_cents, deposit_cents, line_total_cents, age_restricted from order_items where order_id = $1 order by id`, [o.id]);
  const history = await q<any>(`select status, note, created_at from order_status_history where order_id = $1 order by created_at, id`, [o.id]);
  const pay = await one<any>(`select checkout_url, status, created_at from payments where order_id = $1 order by created_at desc limit 1`, [o.id]);
  const s = await getSettings();
  const payOpen = f.status === 'awaiting_payment' && pay?.status === 'open' && Date.now() - new Date(pay.created_at).getTime() < 15 * 60_000;
  return c.json({
    number: f.number, status: f.status, statusLabel: STATUS_LABELS[f.status], paymentStatus: f.payment_status,
    paymentMethod: f.payment_method, createdAt: f.created_at, paidAt: f.paid_at, deliveredAt: f.delivered_at,
    estimatedDeliveryAt: f.estimated_delivery_at, cancelReason: f.cancel_reason,
    contactName: f.contact_name, contactEmail: f.contact_email,
    address: { street: f.street, houseNumber: f.house_number, addition: f.addition, postcode: f.postcode, city: f.city },
    instructions: f.instructions, items,
    history: history.map((h) => ({ ...h, label: STATUS_LABELS[h.status] ?? h.status })),
    totals: {
      itemsTotalCents: f.items_total_cents, depositTotalCents: f.deposit_total_cents, codeDiscountCents: f.code_discount_cents,
      rewardDiscountCents: f.reward_discount_cents, deliveryFeeCents: f.delivery_fee_cents, totalCents: f.total_cents,
    },
    pointsToEarn: f.points_to_earn, pointsRedeemed: f.points_redeemed, pointsAwarded: !!f.points_awarded_at, isGuest: !o.user_id,
    loyaltyAwardOn: s.loyalty.awardOn,
    containsAgeRestricted: f.contains_age_restricted, idCheckStatus: f.id_check_status,
    payUrl: payOpen ? pay.checkout_url : null,
    canRetryPayment: f.status === 'awaiting_payment' && !payOpen,
    storePhone: s.store.phone, liveTracking: false,
  });
});

export default serve(app);
