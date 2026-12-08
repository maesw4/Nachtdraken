// Order lifecycle: creation (authoritative pricing in a transaction), payment updates,
// status changes, ID check for 18+ products, cancellations and refunds.
import type { PoolClient } from 'pg';
import { one, q, tx, pool } from '../db.js';
import { env } from '../env.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors.js';
import { amsterdamParts, euro, timeOnly } from '../lib/format.js';
import { newToken, sha256 } from '../lib/security.js';
import { coverageFor, GeocoderUnavailable, lookupAddress } from './delivery.js';
import { itemsTableHtml, queueEmail } from './email.js';
import { applyPoints, reversePoints } from './loyalty.js';
import { logEvent, resolveOrderCustomer } from './crm.js';
import { createPayment, fetchPaymentStatus, refundPayment, activeProvider, type PayStatus } from './payments.js';
import { priceCart } from './pricing.js';
import { getSettings, openingState } from './settings.js';

export const STATUS_LABELS: Record<string, string> = {
  awaiting_payment: 'Wacht op betaling', new: 'Nieuw', preparing: 'Wordt klaargemaakt', ready: 'Klaar voor bezorging',
  out_for_delivery: 'Onderweg', delivered: 'Bezorgd', cancelled: 'Geannuleerd', payment_failed: 'Betaling mislukt',
};

const FLOW = ['new', 'preparing', 'ready', 'out_for_delivery', 'delivered'];

export interface CheckoutInput {
  cartId: string;
  userId: string | null;
  name: string; email: string; phone: string;
  postcode: string; houseNumber: string; addition: string;
  instructions: string;
  paymentMethod: string;
  code: string | null; rewardId: string | null;
  birthDate: string | null;
  marketingOptIn: boolean;
  saveAddress: boolean;
  acceptTerms: boolean;
}

export function ageOn(birthDate: string, ymd: string) {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [y, m, d] = ymd.split('-').map(Number);
  return y! - by! - (m! < bm! || (m === bm && d! < bd!) ? 1 : 0);
}

async function nextOrderNumber(c: PoolClient) {
  const n = (await one<{ n: number }>(`SELECT nextval('order_number_seq')::int n`, [], c))!.n;
  const { ymd } = amsterdamParts();
  return `ND${ymd.slice(2, 4)}${ymd.slice(5, 7)}-${n}`;
}

export async function createOrder(input: CheckoutInput) {
  const s = await getSettings();
  const state = openingState(s);
  if (!state.open) throw conflict('We zijn op dit moment gesloten. Je kunt bestellen zodra we weer open zijn.', 'closed');
  if (!input.acceptTerms) throw badRequest('Ga akkoord met de algemene voorwaarden om te bestellen.');
  if (!activeProvider()) throw new HttpError(503, 'Online betalen is tijdelijk niet beschikbaar.', 'no_payment_provider');

  let address;
  try {
    address = await lookupAddress(input.postcode, input.houseNumber, input.addition);
  } catch (e) {
    if (e instanceof GeocoderUnavailable) throw new HttpError(503, 'We kunnen je adres nu niet controleren. Probeer het zo opnieuw.', 'geocoder');
    throw e;
  }
  if (!address) throw badRequest('Dit adres kunnen we niet vinden. Controleer je postcode, huisnummer en toevoeging.', { field: 'houseNumber' });
  const coverage = await coverageFor(address, address.postcode);
  if (!coverage.deliverable || !coverage.zone) throw conflict(coverage.message, 'out_of_area');
  const zone = coverage.zone;

  const accessToken = newToken(18);

  const order = await tx(async (c) => {
    const cart = await one<{ id: string }>(`SELECT id FROM carts WHERE id = $1 FOR UPDATE`, [input.cartId], c);
    if (!cart) throw badRequest('Je winkelmandje is leeg.');
    const items = await q<{ product_id: string; qty: number }>(`SELECT product_id, qty FROM cart_items WHERE cart_id = $1`, [cart.id], c);
    if (!items.length) throw badRequest('Je winkelmandje is leeg.');

    const cust = await resolveOrderCustomer(c, { userId: input.userId, email: input.email, name: input.name, phone: input.phone });
    const t = await priceCart({
      items: items.map((i) => ({ productId: i.product_id, qty: i.qty })),
      customerId: cust.id, email: input.email, registeredCustomerId: cust.registered ? cust.id : null,
      code: input.code, rewardId: input.rewardId, zone, lock: true,
    }, c);

    if (t.hasIssues) throw new HttpError(409, 'Niet alle producten in je mandje zijn beschikbaar. Pas je mandje aan.', 'cart_issues', t.lines.filter((l) => l.issue));
    if (t.lines.length === 0) throw badRequest('Je winkelmandje is leeg.');
    if (t.belowMinimum) throw conflict(`Het minimale bestelbedrag op jouw adres is ${euro(t.minOrderCents)}.`, 'below_minimum');
    if (input.code && t.codeError) throw conflict(t.codeError, 'code_invalid');
    if (input.rewardId && t.rewardError) throw conflict(t.rewardError, 'reward_invalid');

    let declaredBirth: string | null = null;
    if (t.containsAgeRestricted) {
      if (!input.birthDate) throw badRequest('Vul je geboortedatum in. Je mandje bevat producten met een leeftijdsgrens van 18 jaar.', { field: 'birthDate' });
      if (ageOn(input.birthDate, amsterdamParts().ymd) < 18) throw conflict('Je moet 18 jaar of ouder zijn om alcohol te bestellen. Verwijder de 18+-producten uit je mandje.', 'underage');
      declaredBirth = input.birthDate;
    }

    const number = await nextOrderNumber(c);
    const o = (await one<any>(
      `INSERT INTO orders (number, customer_id, cart_id, payment_method, access_token_hash, contact_name, contact_email, contact_phone,
         postcode, house_number, addition, street, city, lat, lng, distance_m, zone_id, instructions,
         items_total_cents, deposit_total_cents, discount_code_id, code_discount_cents, reward_id, reward_discount_cents, points_redeemed,
         delivery_fee_cents, total_cents, points_to_earn, contains_age_restricted, declared_birth_date, id_check_status, marketing_opt_in)
       VALUES ($1,$2,$32,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)
       RETURNING *`,
      [number, cust.id, input.paymentMethod, sha256(accessToken), input.name, input.email.trim(), input.phone,
        address.postcode, address.houseNumber, address.addition, address.street, address.city, address.lat, address.lng,
        coverage.distanceM, zone.id, input.instructions, t.itemsTotalCents, t.depositTotalCents, t.code?.id ?? null, t.codeDiscountCents,
        t.reward?.id ?? null, t.rewardDiscountCents, t.reward?.pointsCost ?? 0, t.deliveryFeeCents, t.totalCents, t.pointsToEarn,
        t.containsAgeRestricted, declaredBirth, t.containsAgeRestricted ? 'vereist' : 'niet_nodig', input.marketingOptIn, cart.id], c))!;

    for (const l of t.lines) {
      await c.query(
        `INSERT INTO order_items (order_id, product_id, name, unit_label, unit_price_cents, original_price_cents, deposit_cents, qty, points_each, line_total_cents, age_restricted)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [o.id, l.productId, l.name, l.unitLabel, l.unitPriceCents, l.originalPriceCents, l.depositCents, l.qty, l.pointsEach, l.lineTotalCents, l.ageRestricted]);
      await c.query(`UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock IS NOT NULL`, [l.productId, l.qty]);
    }
    await c.query(`INSERT INTO order_status_history (order_id, status, note) VALUES ($1,'awaiting_payment','Bestelling geplaatst')`, [o.id]);
    if (t.code) await c.query(`INSERT INTO discount_redemptions (code_id, order_id, customer_id) VALUES ($1,$2,$3)`, [t.code.id, o.id, cust.id]);
    if (t.reward) {
      await applyPoints(c, { customerId: cust.id, orderId: o.id, type: 'redeem', points: -t.reward.pointsCost, description: `Ingewisseld: ${t.reward.name} (${number})`, key: `redeem:${o.id}` });
    }
    if (input.marketingOptIn) {
      await c.query(`UPDATE customers SET marketing_consent = true, marketing_consent_at = now(), marketing_consent_source = 'afrekenen' WHERE id = $1 AND NOT marketing_consent`, [cust.id]);
    }
    if (input.saveAddress && cust.registered) {
      const dup = await one(`SELECT 1 FROM addresses WHERE customer_id = $1 AND postcode = $2 AND house_number = $3 AND addition = $4`, [cust.id, address.postcode, address.houseNumber, address.addition], c);
      if (!dup) {
        const hasDefault = await one(`SELECT 1 FROM addresses WHERE customer_id = $1 AND is_default`, [cust.id], c);
        await c.query(`INSERT INTO addresses (customer_id, postcode, house_number, addition, street, city, lat, lng, instructions, is_default)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [cust.id, address.postcode, address.houseNumber, address.addition, address.street, address.city, address.lat, address.lng, input.instructions, !hasDefault]);
      }
    }
    if (input.birthDate) await c.query(`UPDATE customers SET birth_date = coalesce(birth_date, $2) WHERE id = $1`, [cust.id, input.birthDate]);
    await c.query(`UPDATE carts SET customer_id = coalesce(customer_id, $2), email = $3 WHERE id = $1`, [cart.id, cust.id, input.email]);
    await logEvent(c, cust.id, 'bestelling', `Bestelling ${number} geplaatst (${euro(t.totalCents)})`, { orderId: o.id });
    return o;
  });

  // Payment is created outside the DB transaction (network call). A failure leaves the order
  // in awaiting_payment; it is then released by the expiry job.
  const pay = await createPayment({ id: order.id, number: order.number, total_cents: order.total_cents, payment_method: order.payment_method, access_token: accessToken });
  await q(`INSERT INTO payments (order_id, provider, provider_payment_id, status, amount_cents, checkout_url) VALUES ($1,$2,$3,$4,$5,$6)`,
    [order.id, pay.provider, pay.providerPaymentId, pay.status, order.total_cents, pay.checkoutUrl]);
  return { number: order.number, accessToken, checkoutUrl: pay.checkoutUrl };
}

/** Release reservations of an order that will never be paid (stock, code, redeemed points). */
async function releaseReservations(c: PoolClient, orderId: string, reason: string) {
  const items = await q<{ product_id: string; qty: number }>(`SELECT product_id, qty FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL`, [orderId], c);
  for (const i of items) await c.query(`UPDATE products SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL`, [i.product_id, i.qty]);
  await c.query(`UPDATE discount_redemptions SET released = true WHERE order_id = $1`, [orderId]);
  await reversePoints(c, `redeem:${orderId}`, 'redeem_reversal', `Punten teruggezet: ${reason}`);
}

export async function orderEmailVars(orderId: string) {
  const o = (await one<any>(`SELECT o.*, c.id AS cust_id FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1`, [orderId]))!;
  const items = await q<any>(`SELECT name, qty, line_total_cents FROM order_items WHERE order_id = $1 ORDER BY id`, [orderId]);
  const totals = [
    { label: 'Producten', cents: o.items_total_cents },
    ...(o.code_discount_cents ? [{ label: 'Kortingscode', cents: -o.code_discount_cents }] : []),
    ...(o.reward_discount_cents ? [{ label: 'Spaarpunten-korting', cents: -o.reward_discount_cents }] : []),
    ...(o.deposit_total_cents ? [{ label: 'Statiegeld', cents: o.deposit_total_cents }] : []),
    { label: 'Bezorgkosten', cents: o.delivery_fee_cents },
    { label: 'Totaal', cents: o.total_cents, bold: true },
  ];
  return {
    order: o,
    vars: {
      naam: o.contact_name.split(' ')[0], bestelnummer: o.number, totaal: euro(o.total_cents),
      adres: `${o.street} ${o.house_number}${o.addition ? '-' + o.addition : ''}, ${o.city}`,
      status: STATUS_LABELS[o.status] ?? o.status,
      verwachte_tijd: o.estimated_delivery_at ? timeOnly(o.estimated_delivery_at) : '',
      volg_url: '', punten: o.points_to_earn,
      id_melding: o.contains_age_restricted ? 'Je bestelling bevat 18+-producten. Onze bezorger vraagt aan de deur om een geldig identiteitsbewijs. Zonder geldig ID kunnen we deze producten niet afgeven.' : '',
    },
    raw: { producten_tabel: itemsTableHtml(items, totals) },
  };
}

function trackingUrl(number: string, token?: string) {
  return token ? `${env.publicUrl}/bestelling/${number}?t=${token}` : `${env.publicUrl}/account/bestellingen/${number}`;
}

/** Called by the webhook, the test provider and the return page. Idempotent. */
export async function syncPayment(providerPaymentId: string) {
  const status = await fetchPaymentStatus(providerPaymentId);
  return applyPaymentStatus(providerPaymentId, status.status, status.method, status.raw);
}

export async function applyPaymentStatus(providerPaymentId: string, status: PayStatus, method: string | null, raw: object = {}) {
  const result = await tx(async (c) => {
    const pay = await one<any>(`SELECT * FROM payments WHERE provider_payment_id = $1 FOR UPDATE`, [providerPaymentId], c);
    if (!pay) throw notFound('Betaling niet gevonden.');
    const o = (await one<any>(`SELECT o.*, z.eta_minutes FROM orders o LEFT JOIN delivery_zones z ON z.id = o.zone_id WHERE o.id = $1 FOR UPDATE OF o`, [pay.order_id], c))!;
    await c.query(`UPDATE payments SET status = $2, method = coalesce($3, method), raw = $4, updated_at = now() WHERE id = $1`, [pay.id, status, method, JSON.stringify(raw)]);

    if (status === 'paid' && (o.status === 'awaiting_payment' || o.status === 'payment_failed') && o.payment_status !== 'paid') {
      if (o.status === 'payment_failed') {
        // Late success after reservations were released (e.g. bank delay): re-apply them.
        await c.query(`UPDATE discount_redemptions SET released = false WHERE order_id = $1`, [o.id]);
        const items = await q<any>(`SELECT product_id, qty FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL`, [o.id], c);
        for (const i of items) await c.query(`UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock IS NOT NULL`, [i.product_id, i.qty]);
        if (o.points_redeemed > 0) {
          await applyPoints(c, { customerId: o.customer_id, orderId: o.id, type: 'redeem', points: -o.points_redeemed,
            description: `Ingewisseld (late betaling ${o.number})`, key: `redeem-late:${o.id}`, allowNegativeBalance: true });
        }
      }
      await c.query(`UPDATE orders SET status = 'new', payment_status = 'paid', paid_at = now(), updated_at = now(),
                       estimated_delivery_at = now() + ($2 || ' minutes')::interval WHERE id = $1`, [o.id, String(o.eta_minutes ?? 30)]);
      await c.query(`INSERT INTO order_status_history (order_id, status, note) VALUES ($1,'new','Betaling ontvangen')`, [o.id]);
      if (o.cart_id) {
        await c.query(`UPDATE carts SET converted_order_id = $2, discount_code = NULL, reward_id = NULL WHERE id = $1`, [o.cart_id, o.id]);
        await c.query(`DELETE FROM cart_items WHERE cart_id = $1`, [o.cart_id]);
      }
      await logEvent(c, o.customer_id, 'betaling', `Betaling ontvangen voor ${o.number} (${euro(o.total_cents)})`, { orderId: o.id });
      return { order: o, event: 'paid' as const };
    }
    if (['failed', 'expired', 'canceled'].includes(status) && o.status === 'awaiting_payment') {
      await c.query(`UPDATE orders SET status = 'payment_failed', payment_status = $2, updated_at = now() WHERE id = $1`, [o.id, status]);
      await c.query(`INSERT INTO order_status_history (order_id, status, note) VALUES ($1,'payment_failed',$2)`, [o.id, `Betaling ${status}`]);
      await releaseReservations(c, o.id, `betaling ${o.number} niet gelukt`);
      await logEvent(c, o.customer_id, 'betaling', `Betaling voor ${o.number} niet gelukt (${status})`, { orderId: o.id });
      return { order: o, event: 'failed' as const };
    }
    return { order: o, event: 'none' as const };
  });

  if (result.event === 'paid') {
    const { order, vars, raw } = await orderEmailVars(result.order.id);
    const v = { ...vars, volg_url: trackingUrl(order.number) };
    await queueEmail({ templateKey: 'order_confirmation', to: order.contact_email, customerId: order.customer_id, orderId: order.id, vars: v, rawVars: raw, dedupeKey: `order_confirmation:${order.id}` });
    await queueEmail({ templateKey: 'payment_confirmation', to: order.contact_email, customerId: order.customer_id, orderId: order.id, vars: v, rawVars: raw, dedupeKey: `payment_confirmation:${order.id}` });
  }
  return result.event;
}

export async function changeStatus(orderId: string, next: string, userId: string, note = '') {
  const out = await tx(async (c) => {
    const o = await one<any>(`SELECT o.*, (c.user_id IS NOT NULL) AS registered FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1 FOR UPDATE OF o`, [orderId], c);
    if (!o) throw notFound('Bestelling niet gevonden.');
    if (next === 'cancelled') throw badRequest('Gebruik "Annuleren" om een bestelling te annuleren.');
    if (!FLOW.includes(next)) throw badRequest('Onbekende status.');
    if (!FLOW.includes(o.status)) throw conflict(`Een bestelling met status "${STATUS_LABELS[o.status]}" kan niet worden bijgewerkt.`);
    if (o.payment_status !== 'paid' && o.payment_status !== 'partially_refunded') throw conflict('Deze bestelling is nog niet betaald.');
    if (FLOW.indexOf(next) <= FLOW.indexOf(o.status)) throw conflict('Een bestelling kan niet terug naar een eerdere status.');
    if (next === 'delivered' && o.id_check_status === 'vereist') throw conflict('Registreer eerst de ID-controle aan de deur (18+-producten).', 'id_check_required');

    await c.query(`UPDATE orders SET status = $2, updated_at = now(), delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END WHERE id = $1`, [o.id, next]);
    await c.query(`INSERT INTO order_status_history (order_id, status, note, user_id) VALUES ($1,$2,$3,$4)`, [o.id, next, note, userId]);
    await logEvent(c, o.customer_id, 'bestelling', `${o.number}: ${STATUS_LABELS[next]}`, { orderId: o.id });

    let earned = 0;
    if (next === 'delivered' && o.registered) {
      const s = await getSettings(c);
      // Points only after a successful, delivered and paid order — once (idempotency key).
      const pts = o.points_to_earn;
      if (s.loyalty.enabled && pts > 0) {
        const ok = await applyPoints(c, { customerId: o.customer_id, orderId: o.id, type: 'earn', points: pts, description: `Gespaard met bestelling ${o.number}`, key: `earn:${o.id}`, createdBy: userId });
        if (ok) earned = pts;
      }
    }
    return { o, earned };
  });

  const { order, vars, raw } = await orderEmailVars(orderId);
  const v = { ...vars, volg_url: trackingUrl(order.number) };
  if (next === 'delivered') {
    await queueEmail({ templateKey: 'delivery_confirmation', to: order.contact_email, customerId: order.customer_id, orderId, vars: v, rawVars: raw, dedupeKey: `delivered:${orderId}` });
    if (out.earned > 0) await notifyPointsEarned(order.customer_id, orderId, out.earned);
  } else {
    const t = await one<any>(`SELECT config FROM email_templates WHERE key = 'order_status'`);
    const statuses: string[] = t?.config?.statuses ?? ['out_for_delivery'];
    if (statuses.includes(next)) {
      await queueEmail({ templateKey: 'order_status', to: order.contact_email, customerId: order.customer_id, orderId, vars: v, rawVars: raw, dedupeKey: `status:${orderId}:${next}` });
    }
  }
  return out;
}

async function notifyPointsEarned(customerId: string, orderId: string, earned: number) {
  const c = await one<any>(`SELECT email, name, points_balance FROM customers WHERE id = $1`, [customerId]);
  if (!c) return;
  const vars = { naam: c.name.split(' ')[0] || 'daar', punten: earned, saldo: c.points_balance, account_url: `${env.publicUrl}/account/punten` };
  await queueEmail({ templateKey: 'points_earned', to: c.email, customerId, orderId, vars, dedupeKey: `points_earned:${orderId}` });
  const reward = await one<any>(`SELECT name, points_cost FROM loyalty_rewards WHERE active AND points_cost <= $1 ORDER BY points_cost DESC LIMIT 1`, [c.points_balance]);
  const s = await getSettings();
  if (reward && s.loyalty.rewardReminderEnabled) {
    await queueEmail({ templateKey: 'reward_available', to: c.email, customerId, vars: { ...vars, beloning: reward.name }, dedupeKey: `reward_available:${customerId}:${reward.points_cost}:${orderId}` });
  }
}

export async function recordIdCheck(orderId: string, result: 'gecontroleerd' | 'geweigerd', userId: string) {
  return tx(async (c) => {
    const o = await one<any>(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId], c);
    if (!o) throw notFound();
    if (o.id_check_status !== 'vereist') throw conflict('Voor deze bestelling is geen ID-controle (meer) nodig.');
    await c.query(`UPDATE orders SET id_check_status = $2, id_checked_by = $3, id_checked_at = now(), updated_at = now() WHERE id = $1`, [orderId, result, userId]);
    const note = result === 'gecontroleerd' ? 'ID gecontroleerd aan de deur: 18+ bevestigd' : 'ID-controle mislukt: 18+-producten niet afgegeven';
    await c.query(`INSERT INTO order_status_history (order_id, status, note, user_id) VALUES ($1,$2,$3,$4)`, [orderId, o.status, note, userId]);
    let refunded = 0;
    if (result === 'geweigerd') {
      // Age-restricted lines are taken back: refund their price + deposit, and do not award their points.
      const r = (await one<any>(`SELECT coalesce(sum(line_total_cents + deposit_cents * qty),0)::int amt, coalesce(sum(points_each * qty),0)::int pts
                                  FROM order_items WHERE order_id = $1 AND age_restricted`, [orderId], c))!;
      const pay = await one<any>(`SELECT * FROM payments WHERE order_id = $1 AND status = 'paid' ORDER BY created_at DESC LIMIT 1`, [orderId], c);
      refunded = Math.min(r.amt, o.total_cents - (pay?.refunded_cents ?? 0));
      if (pay && refunded > 0) {
        await refundPayment(pay.provider_payment_id, refunded, `${o.number}: 18+-producten niet afgegeven`, c);
        await c.query(`UPDATE orders SET payment_status = 'partially_refunded' WHERE id = $1`, [orderId]);
      }
      await c.query(`UPDATE orders SET points_to_earn = greatest(0, points_to_earn - $2) WHERE id = $1`, [orderId, r.pts]);
    }
    await logEvent(c, o.customer_id, 'bestelling', `${o.number}: ${note}${refunded ? ` — ${euro(refunded)} terugbetaald` : ''}`, { orderId });
    return { refunded };
  });
}

/** Cancel an order (any status before delivered). Paid orders are refunded in full. */
export async function cancelOrder(orderId: string, reason: string, userId: string | null) {
  const res = await tx(async (c) => {
    const o = await one<any>(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId], c);
    if (!o) throw notFound();
    if (['delivered', 'cancelled'].includes(o.status)) throw conflict('Deze bestelling kan niet meer worden geannuleerd.');
    let refunded = 0;
    if (o.payment_status === 'paid' || o.payment_status === 'partially_refunded') {
      const pay = await one<any>(`SELECT * FROM payments WHERE order_id = $1 AND status = 'paid' ORDER BY created_at DESC LIMIT 1`, [orderId], c);
      const remaining = o.total_cents - (pay?.refunded_cents ?? 0);
      if (pay && remaining > 0) {
        await refundPayment(pay.provider_payment_id, remaining, `${o.number} geannuleerd`, c);
        refunded = remaining;
      }
    }
    await c.query(`UPDATE orders SET status = 'cancelled', cancel_reason = $2, cancelled_at = now(), updated_at = now(),
                     payment_status = CASE WHEN payment_status IN ('paid','partially_refunded') THEN 'refunded' ELSE
                                      CASE WHEN payment_status = 'open' THEN 'canceled' ELSE payment_status END END
                   WHERE id = $1`, [orderId, reason]);
    await c.query(`INSERT INTO order_status_history (order_id, status, note, user_id) VALUES ($1,'cancelled',$2,$3)`, [orderId, reason, userId]);
    if (o.status !== 'payment_failed') await releaseReservations(c, orderId, `${o.number} geannuleerd`);
    await reversePoints(c, `earn:${orderId}`, 'earn_reversal', `${o.number} geannuleerd`, userId);
    await logEvent(c, o.customer_id, 'bestelling', `${o.number} geannuleerd${refunded ? ` — ${euro(refunded)} terugbetaald` : ''}`, { orderId, reason });
    return { refunded, wasPaid: refunded > 0, order: o };
  });
  const { order, vars, raw } = await orderEmailVars(orderId);
  await queueEmail({ templateKey: 'order_status', to: order.contact_email, customerId: order.customer_id, orderId,
    vars: { ...vars, volg_url: trackingUrl(order.number), extra: res.wasPaid ? `Het bedrag van ${euro(res.refunded)} storten we terug; dit duurt meestal 1–3 werkdagen.` : '' },
    rawVars: raw, dedupeKey: `status:${orderId}:cancelled` });
  return res;
}

/** Refund (part of) a delivered order, e.g. after a complaint. Earned points are reversed pro rata. */
export async function refundOrder(orderId: string, amountCents: number, reason: string, userId: string) {
  return tx(async (c) => {
    const o = await one<any>(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId], c);
    if (!o) throw notFound();
    const pay = await one<any>(`SELECT * FROM payments WHERE order_id = $1 AND status = 'paid' ORDER BY created_at DESC LIMIT 1`, [orderId], c);
    if (!pay) throw conflict('Er is geen betaling om terug te storten.');
    const remaining = o.total_cents - pay.refunded_cents;
    if (amountCents <= 0 || amountCents > remaining) throw badRequest(`Je kunt maximaal ${euro(remaining)} terugbetalen.`);
    await refundPayment(pay.provider_payment_id, amountCents, `${o.number}: ${reason}`, c);
    const full = amountCents === remaining;
    await c.query(`UPDATE orders SET payment_status = $2, updated_at = now() WHERE id = $1`, [orderId, full ? 'refunded' : 'partially_refunded']);
    await c.query(`INSERT INTO order_status_history (order_id, status, note, user_id) VALUES ($1,$2,$3,$4)`, [orderId, o.status, `Terugbetaling ${euro(amountCents)}: ${reason}`, userId]);
    const earned = await one<any>(`SELECT points FROM points_transactions WHERE idempotency_key = $1`, [`earn:${orderId}`], c);
    if (earned) {
      const take = full ? earned.points : Math.floor((earned.points * amountCents) / o.total_cents);
      if (take > 0) await applyPoints(c, { customerId: o.customer_id, orderId, type: 'earn_reversal', points: -take, description: `Terugbetaling ${o.number}`, key: `refund:${pay.id}:${pay.refunded_cents + amountCents}`, createdBy: userId, allowNegativeBalance: true });
    }
    await logEvent(c, o.customer_id, 'betaling', `${euro(amountCents)} terugbetaald voor ${o.number}: ${reason}`, { orderId });
    return { refunded: amountCents };
  });
}

/** Expire orders that were never paid (e.g. abandoned at the bank page). */
export async function expireStaleOrders() {
  const stale = await q<{ provider_payment_id: string; provider: string }>(
    `SELECT p.provider_payment_id, p.provider FROM orders o JOIN payments p ON p.order_id = o.id
      WHERE o.status = 'awaiting_payment' AND o.created_at < now() - interval '45 minutes'`);
  for (const p of stale) {
    try {
      if (p.provider === 'mollie') {
        const st = await syncPayment(p.provider_payment_id);
        if (st !== 'none') continue;
      }
      await applyPaymentStatus(p.provider_payment_id, 'expired', null, { reason: 'timeout' });
    } catch (e) {
      console.error('expire failed', p.provider_payment_id, e);
    }
  }
  // Orders where creating the payment itself failed (no payments row)
  const orphans = await q<{ id: string; number: string }>(
    `SELECT o.id, o.number FROM orders o WHERE o.status = 'awaiting_payment' AND o.created_at < now() - interval '45 minutes'
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id)`);
  for (const o of orphans) {
    await tx(async (c) => {
      await c.query(`UPDATE orders SET status = 'payment_failed', payment_status = 'failed' WHERE id = $1 AND status = 'awaiting_payment'`, [o.id]);
      await releaseReservations(c, o.id, `betaling ${o.number} niet gestart`);
    });
  }
}
