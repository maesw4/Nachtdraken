// Order lifecycle: creation (authoritative pricing inside a transaction), payment creation and updates, status
// changes, ID check for 18+ products, cancellations and refunds. Loyalty points are credited once per order
// (idempotency key earn:<order>) when the payment is confirmed — or on delivery, if the shop chose that setting.
import { one, q, tx, type Db } from './db.ts';
import { env } from './env.ts';
import { badRequest, conflict, forbidden, HttpError, notFound } from './errors.ts';
import { amsterdamParts, dateTime, euro, timeOnly } from './format.ts';
import { newToken, sha256 } from './security.ts';
import { coverageFor, GeocoderUnavailable, lookupAddress } from './delivery.ts';
import { infoTable, itemsTable, queueEmail, sendSoon } from './email.ts';
import { applyPoints, awardOrderPoints, reversePoints } from './loyalty.ts';
import { logEvent, resolveOrderCustomer } from './crm.ts';
import { activeProvider, createProviderPayment, fetchPaymentStatus, fetchProviderRefunds, refundPayment, type PayStatus } from './payments.ts';
import { priceCart } from './pricing.ts';
import { getSettings, openingState } from './settings.ts';
import type { AuthUser } from './http.ts';

export const STATUS_LABELS: Record<string, string> = {
  awaiting_payment: 'Wacht op betaling', new: 'Nieuw', preparing: 'Wordt klaargemaakt', ready: 'Klaar voor bezorging',
  out_for_delivery: 'Onderweg', delivered: 'Bezorgd', cancelled: 'Geannuleerd', payment_failed: 'Betaling mislukt',
};
const FLOW = ['new', 'preparing', 'ready', 'out_for_delivery', 'delivered'];

export interface CheckoutInput {
  cartId: string; user: AuthUser | null;
  name: string; email: string; phone: string;
  postcode: string; houseNumber: string; addition: string; instructions: string;
  paymentMethod: string; code: string | null; redemptionId: string | null;
  birthDate: string | null; marketingOptIn: boolean; saveAddress: boolean; acceptTerms: boolean;
  idempotencyKey: string | null;
  analyticsSession?: string | null;   // anonymous analytics session (only when the visitor accepted analytics)
}

export function ageOn(birthDate: string, ymd: string) {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [y, m, d] = ymd.split('-').map(Number);
  return y! - by! - (m! < bm! || (m === bm && d! < bd!) ? 1 : 0);
}

/** Marks stock changes in this transaction for the inventory_movements trigger. */
async function stockContext(db: Db, reason: string, orderId: string | null, actor: string | null) {
  await db.query(`select set_config('nachtdraken.stock_reason', $1, true), set_config('nachtdraken.stock_order', $2, true), set_config('nachtdraken.actor', $3, true)`,
    [reason, orderId ?? '', actor ?? '']);
}

export async function createOrder(input: CheckoutInput) {
  const s = await getSettings();
  if (!openingState(s).open) throw conflict('We zijn op dit moment gesloten. Je kunt bestellen zodra we weer open zijn.', 'closed');
  if (!input.acceptTerms) throw badRequest('Ga akkoord met de algemene voorwaarden om te bestellen.');
  if (!activeProvider()) throw new HttpError(503, 'Online betalen is tijdelijk niet beschikbaar.', 'no_payment_provider');

  // Same idempotency key again (double click, network retry) → return the order that was already created.
  if (input.idempotencyKey) {
    const prev = await one<any>(`select o.id, o.number, o.status, p.checkout_url from orders o left join lateral
                                   (select checkout_url from payments where order_id = o.id order by created_at desc limit 1) p on true
                                  where o.idempotency_key = $1`, [input.idempotencyKey]);
    if (prev) {
      if (prev.status !== 'awaiting_payment' || !prev.checkout_url) throw conflict('Deze bestelling is al geplaatst.', 'duplicate_order');
      return { number: prev.number, accessToken: null, checkoutUrl: prev.checkout_url, duplicate: true };
    }
  }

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
  const accessHash = await sha256(accessToken);

  const order = await tx(async (c) => {
    const cart = await one<{ id: string }>(`select id from shopping_carts where id = $1 and converted_order_id is null for update`, [input.cartId], c);
    if (!cart) throw badRequest('Je winkelmandje is leeg.');
    const items = await q<{ product_id: string; qty: number }>(`select product_id, qty from cart_items where cart_id = $1`, [cart.id], c);
    if (!items.length) throw badRequest('Je winkelmandje is leeg.');

    const cust = await resolveOrderCustomer(c, { user: input.user, email: input.email, name: input.name, phone: input.phone });
    if (cust.status === 'geblokkeerd') throw forbidden('Bestellen is voor dit account niet mogelijk. Neem contact met ons op.');
    const t = await priceCart({
      items: items.map((i) => ({ productId: i.product_id, qty: i.qty })),
      customerId: cust.id, email: input.email, registeredCustomerId: cust.registered ? cust.id : null,
      code: input.code, redemptionId: input.redemptionId, zone, lock: true,
    }, c);

    if (t.hasIssues) throw new HttpError(409, 'Niet alle producten in je mandje zijn beschikbaar. Pas je mandje aan.', 'cart_issues', t.lines.filter((l) => l.issue));
    if (t.lines.length === 0) throw badRequest('Je winkelmandje is leeg.');
    if (t.belowMinimum) throw conflict(`Het minimale bestelbedrag op jouw adres is ${euro(t.minOrderCents)}.`, 'below_minimum');
    if (input.code && t.codeError) throw conflict(t.codeError, 'code_invalid');
    if (input.redemptionId && t.rewardError) throw conflict(t.rewardError, 'reward_invalid');

    let declaredBirth: string | null = null;
    if (t.containsAgeRestricted) {
      if (!input.birthDate) throw badRequest('Vul je geboortedatum in. Je mandje bevat producten met een leeftijdsgrens van 18 jaar.', { field: 'birthDate' });
      if (ageOn(input.birthDate, amsterdamParts().ymd) < 18) throw conflict('Je moet 18 jaar of ouder zijn om alcohol te bestellen. Verwijder de 18+-producten uit je mandje.', 'underage');
      declaredBirth = input.birthDate;
    }

    const number = (await one<{ n: string }>(`select next_order_number() n`, [], c))!.n;
    const o = (await one<any>(
      `insert into orders (number, customer_id, cart_id, payment_method, access_token_hash, idempotency_key, contact_name, contact_email, contact_phone,
         postcode, house_number, addition, street, city, lat, lng, distance_m, zone_id, instructions,
         items_total_cents, deposit_total_cents, discount_code_id, code_discount_cents, redemption_id, reward_discount_cents, points_redeemed,
         delivery_fee_cents, total_cents, points_to_earn, contains_age_restricted, declared_birth_date, id_check_status, marketing_opt_in, analytics_session)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34)
       returning *`,
      [number, cust.id, cart.id, input.paymentMethod, accessHash, input.idempotencyKey, input.name, input.email.trim().toLowerCase(), input.phone,
        address.postcode, address.houseNumber, address.addition, address.street, address.city, address.lat, address.lng,
        coverage.distanceM, zone.id, input.instructions, t.itemsTotalCents, t.depositTotalCents, t.code?.id ?? null, t.codeDiscountCents,
        t.reward?.redemptionId ?? null, t.rewardDiscountCents, t.reward?.pointsCost ?? 0, t.deliveryFeeCents, t.totalCents, t.pointsToEarn,
        t.containsAgeRestricted, declaredBirth, t.containsAgeRestricted ? 'vereist' : 'niet_nodig', input.marketingOptIn, input.analyticsSession ?? null], c))!;

    await stockContext(c, 'order', o.id, input.user?.id ?? null);
    for (const l of t.lines) {
      await c.query(
        `insert into order_items (order_id, product_id, name, unit_label, unit_price_cents, original_price_cents, deposit_cents, qty, points_each, line_total_cents, age_restricted)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [o.id, l.productId, l.name, l.unitLabel, l.unitPriceCents, l.originalPriceCents, l.depositCents, l.qty, l.pointsEach, l.lineTotalCents, l.ageRestricted]);
      await c.query(`update products set stock = stock - $2 where id = $1 and stock is not null`, [l.productId, l.qty]);
    }
    await c.query(`insert into order_status_history (order_id, status, note) values ($1,'awaiting_payment','Bestelling geplaatst')`, [o.id]);
    if (t.code) await c.query(`insert into discount_redemptions (code_id, order_id, customer_id) values ($1,$2,$3)`, [t.code.id, o.id, cust.id]);
    if (t.reward) await c.query(`update loyalty_redemptions set status = 'reserved', order_id = $2 where id = $1 and status = 'active'`, [t.reward.redemptionId, o.id]);
    if (input.marketingOptIn) {
      const r = await c.query(`update customers set marketing_consent = true, marketing_consent_at = now(), marketing_consent_source = 'afrekenen' where id = $1 and not marketing_consent`, [cust.id]);
      if (r.rowCount) await logEvent(c, cust.id, 'toestemming', 'Aangemeld voor nieuws en aanbiedingen (afrekenen)');
    }
    if (input.saveAddress && cust.registered) {
      const dup = await one(`select 1 from addresses where customer_id = $1 and postcode = $2 and house_number = $3 and addition = $4`, [cust.id, address.postcode, address.houseNumber, address.addition], c);
      if (!dup) {
        const hasDefault = await one(`select 1 from addresses where customer_id = $1 and is_default`, [cust.id], c);
        await c.query(`insert into addresses (customer_id, postcode, house_number, addition, street, city, lat, lng, instructions, is_default)
                       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [cust.id, address.postcode, address.houseNumber, address.addition, address.street, address.city, address.lat, address.lng, input.instructions, !hasDefault]);
      }
    }
    if (input.birthDate) await c.query(`update customers set birth_date = coalesce(birth_date, $2::date) where id = $1`, [cust.id, input.birthDate]);
    await c.query(`update shopping_carts set customer_id = coalesce(customer_id, $2), email = $3 where id = $1`, [cart.id, cust.id, input.email]);
    await logEvent(c, cust.id, 'bestelling', `Bestelling ${number} geplaatst (${euro(t.totalCents)})`, { orderId: o.id });
    return o;
  });

  // The payment is created outside the database transaction (network call). If it fails the order stays
  // 'awaiting_payment' and the customer can retry from the order page (create-payment); unpaid orders expire.
  const pay = await startPayment(order, accessToken);
  return { number: order.number, accessToken, checkoutUrl: pay.checkoutUrl, duplicate: false };
}

/** Creates a provider payment for an unpaid order and stores it. */
export async function startPayment(order: { id: string; number: string; total_cents: number; payment_method: string }, accessToken: string | null) {
  const pay = await createProviderPayment({ ...order, access_token: accessToken });
  await q(`insert into payments (order_id, provider, provider_payment_id, status, amount_cents, checkout_url) values ($1,$2,$3,$4,$5,$6)`,
    [order.id, pay.provider, pay.providerPaymentId, pay.status, order.total_cents, pay.checkoutUrl]);
  return pay;
}

/** Puts the items of an order's lines back into stock, once per line (order_items.restocked). */
async function restockLines(c: Db, orderId: string, which: 'all' | 'age_restricted') {
  const items = await q<{ id: string; product_id: string; qty: number }>(
    `update order_items set restocked = true
      where order_id = $1 and product_id is not null and not restocked and ($2 = 'all' or age_restricted)
      returning id, product_id, qty`, [orderId, which], c);
  for (const i of items) await c.query(`update products set stock = stock + $2 where id = $1 and stock is not null`, [i.product_id, i.qty]);
  return items.length;
}

/** Releases what an unpaid order reserved: stock, discount-code use and the loyalty voucher (points stay on the voucher). */
async function releaseReservations(c: Db, orderId: string, actor: string | null) {
  await stockContext(c, 'order_release', orderId, actor);
  await restockLines(c, orderId, 'all');
  await c.query(`update discount_redemptions set released = true where order_id = $1`, [orderId]);
  await c.query(`update orders set analytics_session = null where id = $1`, [orderId]);
  await c.query(`update loyalty_redemptions set status = 'active', order_id = null where order_id = $1 and status = 'reserved'`, [orderId]);
}

export const PAY_METHOD_LABELS: Record<string, string> = { ideal: 'iDEAL', creditcard: 'Creditcard', applepay: 'Apple Pay', bancontact: 'Bancontact', test: 'Testbetaling' };
const PAY_STATUS_LABELS: Record<string, string> = { paid: 'Betaald', open: 'Nog niet betaald', refunded: 'Terugbetaald', partially_refunded: 'Deels terugbetaald', canceled: 'Geannuleerd', failed: 'Mislukt', expired: 'Verlopen' };

/** Everything the order e-mails can show. Tables come as raw html (+ a __text twin for the plain-text version). */
export async function orderEmailVars(orderId: string) {
  const o = (await one<any>(`select o.*, dc.code as discount_code from orders o left join discount_codes dc on dc.id = o.discount_code_id where o.id = $1`, [orderId]))!;
  const items = await q<any>(`select name, unit_label, qty, unit_price_cents, line_total_cents from order_items where order_id = $1 order by id`, [orderId]);
  const pay = await one<any>(`select method, amount_cents, updated_at from payments where order_id = $1 and status = 'paid' order by created_at desc limit 1`, [orderId]);
  const totals = [
    { label: 'Producten', cents: o.items_total_cents },
    ...(o.code_discount_cents ? [{ label: `Kortingscode${o.discount_code ? ` ${o.discount_code}` : ''}`, cents: -o.code_discount_cents }] : []),
    ...(o.reward_discount_cents ? [{ label: 'Spaarpunten-korting', cents: -o.reward_discount_cents }] : []),
    ...(o.deposit_total_cents ? [{ label: 'Statiegeld', cents: o.deposit_total_cents }] : []),
    { label: o.delivery_fee_cents ? 'Bezorgkosten' : 'Bezorgkosten (gratis)', cents: o.delivery_fee_cents },
    { label: 'Totaal', cents: o.total_cents, bold: true },
  ];
  const adres = `${o.street} ${o.house_number}${o.addition ? '-' + o.addition : ''}, ${o.city}`;
  const eta = o.estimated_delivery_at ? timeOnly(o.estimated_delivery_at) : '';
  const method = PAY_METHOD_LABELS[pay?.method ?? o.payment_method] ?? (pay?.method ?? o.payment_method ?? '');
  const products = itemsTable(items, totals);
  const info = infoTable([
    ['Bestelnummer', o.number], ['Besteld op', dateTime(o.created_at)],
    ['Betaalstatus', `${PAY_STATUS_LABELS[o.payment_status] ?? o.payment_status}${method ? ` (${method})` : ''}`],
    ['Bezorgadres', adres], ['Verwachte bezorging', eta ? `rond ${eta}` : ''],
  ]);
  const payInfo = infoTable([
    ['Bestelnummer', o.number], ['Betaald bedrag', euro(pay?.amount_cents ?? o.total_cents)], ['Betaalmethode', method],
    ['Datum', pay ? dateTime(pay.updated_at) : ''], ['Status', 'Betaling geslaagd'],
  ]);
  return {
    order: o,
    vars: {
      naam: o.contact_name.split(' ')[0], bestelnummer: o.number, totaal: euro(o.total_cents), adres,
      status: STATUS_LABELS[o.status] ?? o.status, verwachte_tijd: eta,
      bezorgmoment: eta ? `We verwachten rond **${eta}** bij je te zijn.` : '',
      volg_url: trackingUrl(o.number), winkel_url: `${env.siteUrl}/winkel`, punten: o.points_to_earn, extra: '',
      betaalmethode: method,
      id_melding: o.contains_age_restricted ? 'Je bestelling bevat 18+-producten. Onze bezorger vraagt aan de deur om een geldig identiteitsbewijs. Zonder geldig ID kunnen we deze producten niet afgeven.' : '',
    } as Record<string, string | number>,
    raw: {
      producten_tabel: products.html, producten_tabel__text: products.text,
      bestelinfo: info.html, bestelinfo__text: info.text,
      betaalinfo: payInfo.html, betaalinfo__text: payInfo.text,
    } as Record<string, string>,
  };
}

/** Guests follow their order via the tracking link in the e-mail; it asks for their e-mail address. */
export const trackingUrl = (number: string) => `${env.siteUrl}/bestelling/${number}`;

/** Queues the order confirmation (+ optional payment receipt) once. Returns the ids of new messages. */
export async function queueOrderConfirmation(orderId: string) {
  const { order, vars, raw } = await orderEmailVars(orderId);
  const a = await queueEmail({ templateKey: 'order_confirmation', to: order.contact_email, customerId: order.customer_id, orderId, vars, rawVars: raw, dedupeKey: `order_confirmation:${orderId}` });
  const b = await queueEmail({ templateKey: 'payment_confirmation', to: order.contact_email, customerId: order.customer_id, orderId, vars, rawVars: raw, dedupeKey: `payment_confirmation:${orderId}` });
  return [a?.id, b?.id];
}

/** Each step of the order has its own template. */
const STATUS_TEMPLATES: Record<string, string> = {
  preparing: 'order_preparing', out_for_delivery: 'order_out_for_delivery', delivered: 'delivery_confirmation', cancelled: 'order_cancelled',
};

/**
 * Queues the e-mail for a status the order has just reached. Called by the backend right after the status change was
 * committed (never by the browser). The dedupe key makes it once per order and status: a second click, a retried
 * request or a repeated webhook finds the existing row and sends nothing.
 */
export async function queueOrderUpdate(orderId: string, status: string, extraVars: Record<string, string> = {}) {
  const { order, vars, raw } = await orderEmailVars(orderId);
  let key = STATUS_TEMPLATES[status];
  if (!key) {
    // Statuses without their own template (e.g. "Klaar voor bezorging") use the generic one, if chosen in its config.
    const t = await one<any>(`select config from email_templates where key = 'order_status'`);
    if (!((t?.config?.statuses ?? []) as string[]).includes(status)) return [];
    key = 'order_status';
  }
  const r = await queueEmail({ templateKey: key, to: order.contact_email, customerId: order.customer_id, orderId,
    vars: { ...vars, status: STATUS_LABELS[status] ?? status, ...extraVars }, rawVars: raw,
    dedupeKey: status === 'delivered' ? `delivered:${orderId}` : `status:${orderId}:${status}` });
  return [r?.id];
}

/**
 * "Terugbetaling verwerkt" — only for refunds the payment provider reports as done ("refunded"), once per refund.
 * Called after every refund we start and from the payment webhook (Mollie calls it when a refund changes).
 */
export async function notifyConfirmedRefunds(orderId: string) {
  const refunds = await q<any>(`select r.*, p.method from payment_refunds r join payments p on p.id = r.payment_id
                                  where r.order_id = $1 and r.status = 'refunded' order by r.created_at`, [orderId]);
  if (!refunds.length) return [];
  const { order, vars } = await orderEmailVars(orderId);
  const ids: (string | undefined)[] = [];
  for (const r of refunds) {
    const method = PAY_METHOD_LABELS[r.method ?? ''] ?? r.method ?? '';
    const info = infoTable([['Bestelnummer', order.number], ['Teruggestort', euro(r.amount_cents)], ['Naar', method ? `je ${method}-rekening` : 'de rekening waarmee je betaalde'],
      ['Verwerkt op', dateTime(r.confirmed_at ?? r.updated_at)]]);
    const m = await queueEmail({ templateKey: 'refund_processed', to: order.contact_email, customerId: order.customer_id, orderId,
      vars: { ...vars, bedrag: euro(r.amount_cents) }, rawVars: { betaalinfo: info.html, betaalinfo__text: info.text },
      dedupeKey: `refund_processed:${r.provider_refund_id}` });
    ids.push(m?.id);
  }
  await sendSoon(ids);
  return ids;
}

/** Brings our refund rows in line with the provider (Mollie). Refunds made in the Mollie dashboard are picked up too. */
export async function syncRefunds(providerPaymentId: string) {
  const list = await fetchProviderRefunds(providerPaymentId);
  if (!list.length) return;
  const pay = await one<any>(`select id, order_id from payments where provider_payment_id = $1`, [providerPaymentId]);
  if (!pay) return;
  for (const r of list) {
    await q(`insert into payment_refunds (order_id, payment_id, provider_refund_id, amount_cents, status, description, confirmed_at)
             values ($1,$2,$3,$4,$5,$6, case when $5 = 'refunded' then now() end)
             on conflict (provider_refund_id) do update set status = excluded.status, updated_at = now(),
               confirmed_at = case when excluded.status = 'refunded' then coalesce(payment_refunds.confirmed_at, now()) else payment_refunds.confirmed_at end`,
      [pay.order_id, pay.id, r.id, r.amountCents, r.status, r.description.slice(0, 300)]);
  }
  await notifyConfirmedRefunds(pay.order_id);
}

async function notifyPointsEarned(customerId: string, orderId: string, earned: number) {
  const c = await one<any>(`select c.email, c.name, coalesce(l.balance, 0) balance from customers c left join loyalty_accounts l on l.customer_id = c.id where c.id = $1`, [customerId]);
  if (!c) return [];
  const vars = { naam: c.name.split(' ')[0] || 'daar', punten: earned, saldo: c.balance, account_url: `${env.siteUrl}/account/punten` };
  const ids = [(await queueEmail({ templateKey: 'points_earned', to: c.email, customerId, orderId, vars, dedupeKey: `points_earned:${orderId}` }))?.id];
  const reward = await one<any>(`select name, points_cost from loyalty_rewards where active and points_cost <= $1 order by points_cost desc limit 1`, [c.balance]);
  const s = await getSettings();
  if (reward && s.loyalty.rewardReminderEnabled) {
    ids.push((await queueEmail({ templateKey: 'reward_available', to: c.email, customerId, vars: { ...vars, beloning: reward.name }, dedupeKey: `reward_available:${customerId}:${reward.points_cost}:${orderId}` }))?.id);
  }
  return ids;
}

/** Fetches the real status from the provider and applies it. Used by the webhook and the return page. Idempotent. */
export async function syncPayment(providerPaymentId: string) {
  const st = await fetchPaymentStatus(providerPaymentId);
  const outcome = await applyPaymentStatus(providerPaymentId, st.status, st.method, st.raw);
  // Mollie also calls the payment webhook when one of its refunds becomes processing / refunded / failed.
  await syncRefunds(providerPaymentId);
  return outcome;
}

export async function applyPaymentStatus(providerPaymentId: string, status: PayStatus, method: string | null, raw: object = {}) {
  const s = await getSettings();
  const result = await tx(async (c) => {
    const pay = await one<any>(`select * from payments where provider_payment_id = $1 for update`, [providerPaymentId], c);
    if (!pay) throw notFound('Betaling niet gevonden.');
    const o = (await one<any>(`select o.*, z.eta_minutes from orders o left join delivery_zones z on z.id = o.zone_id where o.id = $1 for update of o`, [pay.order_id], c))!;
    await c.query(`update payments set status = $2, method = coalesce($3, method), raw = $4 where id = $1`, [pay.id, status, method, JSON.stringify(raw)]);

    if (status === 'paid' && (o.status === 'awaiting_payment' || o.status === 'payment_failed') && o.payment_status !== 'paid') {
      if (o.status === 'payment_failed') {
        // Late success after the reservations were released (bank delay): take them again.
        await stockContext(c, 'order', o.id, null);
        await c.query(`update discount_redemptions set released = false where order_id = $1`, [o.id]);
        const items = await q<any>(`update order_items set restocked = false where order_id = $1 and product_id is not null and restocked returning product_id, qty`, [o.id], c);
        for (const i of items) await c.query(`update products set stock = greatest(0, stock - $2) where id = $1 and stock is not null`, [i.product_id, i.qty]);
        if (o.redemption_id) {
          const red = await one<any>(`select * from loyalty_redemptions where id = $1 for update`, [o.redemption_id], c);
          if (red?.status === 'cancelled') {
            // The voucher was turned back into points in the meantime: deduct them again (may go negative).
            await applyPoints(c, { customerId: o.customer_id, orderId: o.id, redemptionId: red.id, type: 'redeem', points: -red.points,
              description: `Ingewisseld (late betaling ${o.number})`, key: `redeem-late:${o.id}`, allowNegativeBalance: true });
          }
        }
      }
      if (o.redemption_id) await c.query(`update loyalty_redemptions set status = 'used', order_id = $2 where id = $1`, [o.redemption_id, o.id]);
      await c.query(`update orders set status = 'new', payment_status = 'paid', paid_at = now(),
                       estimated_delivery_at = now() + make_interval(mins => $2) where id = $1`, [o.id, o.eta_minutes ?? 30]);
      await c.query(`insert into order_status_history (order_id, status, note) values ($1,'new','Betaling ontvangen')`, [o.id]);
      if (o.cart_id) {
        await c.query(`update shopping_carts set converted_order_id = $2, discount_code = null, redemption_id = null where id = $1`, [o.cart_id, o.id]);
        await c.query(`delete from cart_items where cart_id = $1`, [o.cart_id]);
      }
      await logEvent(c, o.customer_id, 'betaling', `Betaling ontvangen voor ${o.number} (${euro(o.total_cents)})`, { orderId: o.id });
      await recordPurchaseAnalytics(c, o);
      const earned = s.loyalty.awardOn === 'paid' ? await awardOrderPoints(c, o.id) : 0;
      return { order: o, event: 'paid' as const, earned };
    }
    if (['failed', 'expired', 'canceled'].includes(status) && o.status === 'awaiting_payment') {
      await c.query(`update orders set status = 'payment_failed', payment_status = $2 where id = $1`, [o.id, status]);
      await c.query(`insert into order_status_history (order_id, status, note) values ($1,'payment_failed',$2)`, [o.id, `Betaling ${status}`]);
      await releaseReservations(c, o.id, null);
      await logEvent(c, o.customer_id, 'betaling', `Betaling voor ${o.number} niet gelukt (${status})`, { orderId: o.id });
      return { order: o, event: 'failed' as const, earned: 0 };
    }
    return { order: o, event: 'none' as const, earned: 0 };
  });

  if (result.event === 'paid') {
    const ids = await queueOrderConfirmation(result.order.id);
    if (result.earned > 0) ids.push(...(await notifyPointsEarned(result.order.customer_id, result.order.id, result.earned)));
    await sendSoon(ids);
  }
  return result.event;
}

/** Purchase events for the analytics funnel: written only here, from a confirmed payment, never by the browser.
 *  The link between the order and the anonymous analytics session is removed right after. */
async function recordPurchaseAnalytics(c: Db, o: { id: string; analytics_session: string | null }) {
  if (!o.analytics_session) return;
  const s = await one(`select 1 from analytics_sessions where id = $1`, [o.analytics_session], c);
  if (s) {
    await c.query(`insert into analytics_events (session_id, type) values ($1, 'order_completed')`, [o.analytics_session]);
    await c.query(`insert into analytics_events (session_id, type, product_id, qty)
                   select $1, 'purchase', product_id, qty from order_items where order_id = $2 and product_id is not null`, [o.analytics_session, o.id]);
  }
  await c.query(`update orders set analytics_session = null where id = $1`, [o.id]);
}

export async function changeStatus(orderId: string, next: string, userId: string, note = '') {
  const s = await getSettings();
  const out = await tx(async (c) => {
    const o = await one<any>(`select * from orders where id = $1 for update`, [orderId], c);
    if (!o) throw notFound('Bestelling niet gevonden.');
    if (next === 'cancelled') throw badRequest('Gebruik "Annuleren" om een bestelling te annuleren.');
    if (!FLOW.includes(next)) throw badRequest('Onbekende status.');
    if (!FLOW.includes(o.status)) throw conflict(`Een bestelling met status "${STATUS_LABELS[o.status]}" kan niet worden bijgewerkt.`);
    if (o.payment_status !== 'paid' && o.payment_status !== 'partially_refunded') throw conflict('Deze bestelling is nog niet betaald.');
    if (FLOW.indexOf(next) <= FLOW.indexOf(o.status)) throw conflict('Een bestelling kan niet terug naar een eerdere status.');
    if (next === 'delivered' && o.id_check_status === 'vereist') throw conflict('Registreer eerst de ID-controle aan de deur (18+-producten).', 'id_check_required');

    await c.query(`update orders set status = $2, delivered_at = case when $2 = 'delivered' then now() else delivered_at end where id = $1`, [o.id, next]);
    await c.query(`insert into order_status_history (order_id, status, note, user_id) values ($1,$2,$3,$4)`, [o.id, next, note, userId]);
    await logEvent(c, o.customer_id, 'bestelling', `${o.number}: ${STATUS_LABELS[next]}`, { orderId: o.id });
    // With awardOn = 'delivered' points are credited now; with 'paid' this is a no-op (already awarded, same key).
    const earned = next === 'delivered' || s.loyalty.awardOn === 'paid' ? await awardOrderPoints(c, o.id, userId) : 0;
    return { o, earned };
  });
  const ids = await queueOrderUpdate(orderId, next);
  if (out.earned > 0) ids.push(...(await notifyPointsEarned(out.o.customer_id, orderId, out.earned)));
  await sendSoon(ids);
  return out;
}

export async function recordIdCheck(orderId: string, result: 'gecontroleerd' | 'geweigerd', userId: string) {
  const out = await tx(async (c) => {
    const o = await one<any>(`select * from orders where id = $1 for update`, [orderId], c);
    if (!o) throw notFound();
    if (o.id_check_status !== 'vereist') throw conflict('Voor deze bestelling is geen ID-controle (meer) nodig.');
    await c.query(`update orders set id_check_status = $2, id_checked_by = $3, id_checked_at = now() where id = $1`, [orderId, result, userId]);
    const note = result === 'gecontroleerd' ? 'ID gecontroleerd aan de deur: 18+ bevestigd' : 'ID-controle mislukt: 18+-producten niet afgegeven';
    await c.query(`insert into order_status_history (order_id, status, note, user_id) values ($1,$2,$3,$4)`, [orderId, o.status, note, userId]);
    let refunded = 0;
    if (result === 'geweigerd') {
      // Age-restricted lines are taken back: refund their price + deposit and take back their points.
      const r = (await one<any>(`select coalesce(sum(line_total_cents + deposit_cents * qty),0)::int amt, coalesce(sum(points_each * qty),0)::int pts
                                  from order_items where order_id = $1 and age_restricted`, [orderId], c))!;
      const pay = await one<any>(`select * from payments where order_id = $1 and status = 'paid' order by created_at desc limit 1`, [orderId], c);
      refunded = Math.min(r.amt, o.total_cents - (pay?.refunded_cents ?? 0));
      if (pay && refunded > 0) {
        await refundPayment(pay.provider_payment_id, refunded, `${o.number}: 18+-producten niet afgegeven`, c);
        await c.query(`update orders set payment_status = 'partially_refunded' where id = $1`, [orderId]);
      }
      if (o.points_awarded_at && r.pts > 0) {
        await applyPoints(c, { customerId: o.customer_id, orderId, type: 'earn_reversal', points: -r.pts, description: `${o.number}: 18+-producten niet afgegeven`,
          key: `idcheck:${orderId}`, createdBy: userId, allowNegativeBalance: true });
      }
      await c.query(`update orders set points_to_earn = greatest(0, points_to_earn - $2) where id = $1`, [orderId, r.pts]);
      // The 18+ items go back to the shop.
      await stockContext(c, 'retour', orderId, userId);
      await restockLines(c, orderId, 'age_restricted');
    }
    await logEvent(c, o.customer_id, 'bestelling', `${o.number}: ${note}${refunded ? ` — ${euro(refunded)} terugbetaald` : ''}`, { orderId });
    return { refunded };
  });
  if (out.refunded) await notifyConfirmedRefunds(orderId);
  return out;
}

/** Cancel an order (any status before delivered). Paid orders are refunded in full; points are returned/taken back. */
export async function cancelOrder(orderId: string, reason: string, userId: string | null) {
  const res = await tx(async (c) => {
    const o = await one<any>(`select * from orders where id = $1 for update`, [orderId], c);
    if (!o) throw notFound();
    if (['delivered', 'cancelled'].includes(o.status)) throw conflict('Deze bestelling kan niet meer worden geannuleerd.');
    let refunded = 0;
    if (o.payment_status === 'paid' || o.payment_status === 'partially_refunded') {
      const pay = await one<any>(`select * from payments where order_id = $1 and status = 'paid' order by created_at desc limit 1 for update`, [orderId], c);
      const remaining = o.total_cents - (pay?.refunded_cents ?? 0);
      if (pay && remaining > 0) {
        await refundPayment(pay.provider_payment_id, remaining, `${o.number} geannuleerd`, c);
        refunded = remaining;
      }
    }
    await c.query(`update orders set status = 'cancelled', cancel_reason = $2, cancelled_at = now(),
                     payment_status = case when payment_status in ('paid','partially_refunded') then 'refunded'
                                           when payment_status = 'open' then 'canceled' else payment_status end
                   where id = $1`, [orderId, reason]);
    await c.query(`insert into order_status_history (order_id, status, note, user_id) values ($1,'cancelled',$2,$3)`, [orderId, reason, userId]);
    if (o.status !== 'payment_failed') await releaseReservations(c, orderId, userId);
    // A voucher used on this order is not lost: the points go back to the customer.
    if (o.redemption_id) {
      const red = await one<any>(`select * from loyalty_redemptions where id = $1 for update`, [o.redemption_id], c);
      if (red && red.status !== 'cancelled') {
        await c.query(`update loyalty_redemptions set status = 'cancelled' where id = $1`, [red.id]);
        await reversePoints(c, `redeem:${red.id}`, 'redeem_reversal', `${o.number} geannuleerd: punten terug`, userId);
        await reversePoints(c, `redeem-late:${o.id}`, 'redeem_reversal', `${o.number} geannuleerd: punten terug`, userId);
      }
    }
    await reversePoints(c, `earn:${orderId}`, 'earn_reversal', `${o.number} geannuleerd`, userId);
    await logEvent(c, o.customer_id, 'bestelling', `${o.number} geannuleerd${refunded ? ` — ${euro(refunded)} terugbetaald` : ''}`, { orderId, reason });
    return { refunded, wasPaid: refunded > 0 };
  });
  const ids = await queueOrderUpdate(orderId, 'cancelled', {
    reden: reason.trim() ? `**Reden:** ${reason.trim()}` : '',
    terugbetaling: res.wasPaid
      ? `Je had al betaald. Het volledige bedrag van **${euro(res.refunded)}** storten we terug naar de rekening waarmee je betaalde. Zodra de terugbetaling is verwerkt, krijg je daarvan een aparte bevestiging.`
      : 'Je hebt niets betaald, dus er wordt ook niets afgeschreven.',
  });
  await sendSoon(ids);
  await notifyConfirmedRefunds(orderId);
  return res;
}

/** Refund (part of) an order, e.g. after a complaint. Earned points are taken back pro rata. */
export async function refundOrder(orderId: string, amountCents: number, reason: string, userId: string, restock = false) {
  const out = await tx(async (c) => {
    const o = await one<any>(`select * from orders where id = $1 for update`, [orderId], c);
    if (!o) throw notFound();
    const pay = await one<any>(`select * from payments where order_id = $1 and status = 'paid' order by created_at desc limit 1 for update`, [orderId], c);
    if (!pay) throw conflict('Er is geen betaling om terug te storten.');
    const remaining = o.total_cents - pay.refunded_cents;
    if (amountCents <= 0 || amountCents > remaining) throw badRequest(`Je kunt maximaal ${euro(remaining)} terugbetalen.`);
    await refundPayment(pay.provider_payment_id, amountCents, `${o.number}: ${reason}`, c);
    const full = amountCents === remaining;
    await c.query(`update orders set payment_status = $2 where id = $1`, [orderId, full ? 'refunded' : 'partially_refunded']);
    await c.query(`insert into order_status_history (order_id, status, note, user_id) values ($1,$2,$3,$4)`, [orderId, o.status, `Terugbetaling ${euro(amountCents)}: ${reason}`, userId]);
    const earned = await one<any>(`select points from loyalty_transactions where idempotency_key = $1`, [`earn:${orderId}`], c);
    let pointsTaken = 0;
    if (earned) {
      const taken = (await one<any>(`select coalesce(-sum(points),0)::int n from loyalty_transactions where order_id = $1 and type = 'earn_reversal'`, [orderId], c))!.n;
      pointsTaken = full ? earned.points - taken : Math.min(earned.points - taken, Math.floor((earned.points * amountCents) / o.total_cents));
      if (pointsTaken > 0) {
        await applyPoints(c, { customerId: o.customer_id, orderId, type: 'earn_reversal', points: -pointsTaken, description: `Terugbetaling ${o.number}`,
          key: `refund:${pay.id}:${pay.refunded_cents + amountCents}`, createdBy: userId, allowNegativeBalance: true });
      }
    }
    let restocked = 0;
    if (restock) {
      // Returned goods: put the order's items back into stock (each line at most once).
      await stockContext(c, 'retour', orderId, userId);
      restocked = await restockLines(c, orderId, 'all');
    }
    await logEvent(c, o.customer_id, 'betaling', `${euro(amountCents)} terugbetaald voor ${o.number}: ${reason}${restocked ? ' (producten terug in voorraad)' : ''}`, { orderId });
    return { refunded: amountCents, pointsReversed: pointsTaken, restocked };
  });
  // The customer hears about it only once the provider confirms the refund (immediately for test payments; for Mollie
  // via the payment webhook, see syncRefunds).
  await notifyConfirmedRefunds(orderId);
  const st = await one<any>(`select status from payment_refunds where order_id = $1 order by created_at desc limit 1`, [orderId]);
  return { ...out, refundStatus: st?.status ?? null };
}

/** Expire orders that were never paid (e.g. abandoned at the bank page). */
export async function expireStaleOrders() {
  const stale = await q<{ provider_payment_id: string; provider: string }>(
    `select distinct on (o.id) p.provider_payment_id, p.provider from orders o join payments p on p.order_id = o.id
      where o.status = 'awaiting_payment' and o.created_at < now() - interval '45 minutes' order by o.id, p.created_at desc`);
  let n = 0;
  for (const p of stale) {
    try {
      if (p.provider === 'mollie') {
        const st = await syncPayment(p.provider_payment_id);
        if (st !== 'none') continue;
      }
      await applyPaymentStatus(p.provider_payment_id, 'expired', null, { reason: 'timeout' });
      n++;
    } catch (e) {
      console.error('[expire] failed for a payment:', (e as Error).message);
    }
  }
  const orphans = await q<{ id: string }>(
    `select o.id from orders o where o.status = 'awaiting_payment' and o.created_at < now() - interval '45 minutes'
       and not exists (select 1 from payments p where p.order_id = o.id)`);
  for (const o of orphans) {
    await tx(async (c) => {
      const r = await c.query(`update orders set status = 'payment_failed', payment_status = 'failed' where id = $1 and status = 'awaiting_payment'`, [o.id]);
      if (r.rowCount) await releaseReservations(c, o.id, null);
    });
    n++;
  }
  return n;
}

/** Order lookup for the tracking page: signed-in owner, staff, or the guest's access token / e-mail address. */
export async function findOrderForViewer(number: string, viewer: { user: AuthUser | null; token?: string | null; email?: string | null }) {
  const o = await one<any>(`select o.*, cu.user_id from orders o join customers cu on cu.id = o.customer_id where o.number = $1`, [number.toUpperCase()]);
  if (!o) return null;
  if (viewer.user && (viewer.user.id === o.user_id || viewer.user.role !== 'customer')) return o;
  if (viewer.token && (await sha256(viewer.token)) === o.access_token_hash) return o;
  if (viewer.email && viewer.email.trim().toLowerCase() === String(o.contact_email).toLowerCase()) return o;
  return null;
}
