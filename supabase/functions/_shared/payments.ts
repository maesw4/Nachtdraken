// Payment providers. Production: Mollie (iDEAL, cards, Apple Pay, Bancontact). The secret key stays in
// Edge Function secrets; browsers only ever receive Mollie's hosted checkout URL.
// Without MOLLIE_API_KEY there is no payment provider — unless ALLOW_TEST_PAYMENTS=true is set explicitly,
// which enables a clearly labelled test page (for development and staging only).
import { env, functionsUrl } from './env.ts';
import { newToken } from './security.ts';
import { one, pool, q, type Db } from './db.ts';

export type PayStatus = 'open' | 'paid' | 'failed' | 'expired' | 'canceled';

export interface CreatedPayment { provider: 'mollie' | 'test'; providerPaymentId: string; checkoutUrl: string; status: PayStatus }

export const MOLLIE_METHODS: Record<string, string> = { ideal: 'ideal', creditcard: 'creditcard', applepay: 'applepay', bancontact: 'bancontact' };

const money = (cents: number) => ({ currency: 'EUR', value: (cents / 100).toFixed(2) });

async function mollie(path: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.mollie.com/v2${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.mollieApiKey}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mollie: ${b?.detail ?? r.status}`);
  return b;
}

export function activeProvider(): 'mollie' | 'test' | null {
  if (env.mollieApiKey) return 'mollie';
  if (env.allowTestPayments) return 'test';
  return null;
}

export async function createProviderPayment(order: { id: string; number: string; total_cents: number; payment_method: string; access_token: string | null }): Promise<CreatedPayment> {
  const provider = activeProvider();
  const redirectUrl = `${env.siteUrl}/bestelling/${order.number}?${order.access_token ? `t=${order.access_token}&` : ''}betaald=1`;
  if (provider === 'mollie') {
    const b: any = {
      amount: money(order.total_cents), description: `Nachtdraken bestelling ${order.number}`,
      redirectUrl, cancelUrl: redirectUrl, locale: 'nl_NL',
      webhookUrl: `${functionsUrl()}/payment-webhook`,
      metadata: { orderId: order.id, orderNumber: order.number },
    };
    if (MOLLIE_METHODS[order.payment_method]) b.method = MOLLIE_METHODS[order.payment_method];
    const p = await mollie('/payments', { method: 'POST', body: JSON.stringify(b) });
    return { provider, providerPaymentId: p.id, checkoutUrl: p._links.checkout.href, status: p.status };
  }
  if (provider === 'test') {
    const id = `tst_${newToken(9)}`;
    return { provider, providerPaymentId: id, checkoutUrl: `${env.siteUrl}/testbetaling/${id}${order.access_token ? `?t=${order.access_token}` : ''}`, status: 'open' };
  }
  throw new Error('Geen betaalprovider geconfigureerd (MOLLIE_API_KEY ontbreekt).');
}

/**
 * Always fetch the status from the provider. Mollie webhooks carry only a payment id and are not signed: by
 * ignoring everything in the request except the id and asking Mollie's API (authenticated with our secret key)
 * for the real status, a forged webhook call can never change an order.
 */
export async function fetchPaymentStatus(providerPaymentId: string, db: Db = pool): Promise<{ status: PayStatus; method: string | null; raw: any }> {
  const row = await one<any>(`select provider, status from payments where provider_payment_id = $1`, [providerPaymentId], db);
  if (!row) throw new Error('Onbekende betaling');
  if (row.provider === 'mollie') {
    const p = await mollie(`/payments/${encodeURIComponent(providerPaymentId)}`);
    const status: PayStatus = p.status === 'authorized' ? 'paid' : p.status === 'pending' ? 'open' : p.status;
    return { status, method: p.method ?? null, raw: { status: p.status, method: p.method, amountRefunded: p.amountRefunded } };
  }
  return { status: row.status, method: 'test', raw: { status: row.status } };
}

export type RefundStatus = 'queued' | 'pending' | 'processing' | 'refunded' | 'failed' | 'canceled';

/**
 * Starts a refund at the provider and records it in payment_refunds with the provider's own status. Mollie usually
 * answers "queued"/"pending": the refund is only final when Mollie reports "refunded" (it then calls our payment
 * webhook, see syncRefunds). Test payments are refunded immediately.
 */
export async function refundPayment(providerPaymentId: string, amountCents: number, description: string, db: Db = pool) {
  const row = await one<any>(`select id, order_id, provider from payments where provider_payment_id = $1`, [providerPaymentId], db);
  if (!row) throw new Error('Onbekende betaling');
  let refundId: string, status: RefundStatus;
  if (row.provider === 'mollie') {
    const r = await mollie(`/payments/${encodeURIComponent(providerPaymentId)}/refunds`, {
      method: 'POST', body: JSON.stringify({ amount: money(amountCents), description }),
    });
    refundId = r.id; status = r.status;
  } else if (!env.allowTestPayments) {
    throw new Error('Testbetalingen kunnen alleen in een testomgeving worden terugbetaald.');
  } else {
    refundId = `tre_${newToken(9)}`; status = 'refunded';
  }
  await q(`update payments set refunded_cents = refunded_cents + $2 where provider_payment_id = $1`, [providerPaymentId, amountCents], db);
  await q(`insert into payment_refunds (order_id, payment_id, provider_refund_id, amount_cents, status, description, confirmed_at)
           values ($1,$2,$3,$4,$5,$6, case when $5 = 'refunded' then now() end)`,
    [row.order_id, row.id, refundId, amountCents, status, description.slice(0, 300)], db);
  return { refundId, status };
}

/** Mollie refunds of a payment, as Mollie reports them now (only for Mollie payments). */
export async function fetchProviderRefunds(providerPaymentId: string): Promise<{ id: string; status: RefundStatus; amountCents: number; description: string }[]> {
  const row = await one<any>(`select provider from payments where provider_payment_id = $1`, [providerPaymentId]);
  if (row?.provider !== 'mollie') return [];
  const b = await mollie(`/payments/${encodeURIComponent(providerPaymentId)}/refunds?limit=250`);
  return (b?._embedded?.refunds ?? []).map((r: any) => ({ id: r.id, status: r.status, amountCents: Math.round(Number(r.amount?.value ?? 0) * 100), description: r.description ?? '' }));
}
