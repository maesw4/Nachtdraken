// Payment providers. Production: Mollie (iDEAL, cards, Apple Pay, Bancontact…).
// Development without MOLLIE_API_KEY: a clearly labelled test provider whose checkout page lets
// the developer choose the outcome. It is refused when NODE_ENV=production.
import { env } from '../env.js';
import { newToken } from '../lib/security.js';
import { one, q, type Db, pool } from '../db.js';

export type PayStatus = 'open' | 'paid' | 'failed' | 'expired' | 'canceled';

export interface CreatedPayment { provider: 'mollie' | 'test'; providerPaymentId: string; checkoutUrl: string; status: PayStatus }

export const MOLLIE_METHODS: Record<string, string> = { ideal: 'ideal', creditcard: 'creditcard', applepay: 'applepay', bancontact: 'bancontact' };

const money = (cents: number) => ({ currency: 'EUR', value: (cents / 100).toFixed(2) });

async function mollie(path: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.mollie.com/v2${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.mollieApiKey}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mollie: ${body?.detail ?? r.status}`);
  return body;
}

export function activeProvider(): 'mollie' | 'test' | null {
  if (env.mollieApiKey) return 'mollie';
  if (env.allowTestPayments) return 'test';
  return null;
}

export async function createPayment(order: { id: string; number: string; total_cents: number; payment_method: string; access_token: string }): Promise<CreatedPayment> {
  const provider = activeProvider();
  const redirectUrl = `${env.publicUrl}/bestelling/${order.number}?t=${order.access_token}&betaald=1`;
  if (provider === 'mollie') {
    const body: any = {
      amount: money(order.total_cents),
      description: `Nachtdraken bestelling ${order.number}`,
      redirectUrl, locale: 'nl_NL',
      metadata: { orderId: order.id, orderNumber: order.number },
    };
    if (MOLLIE_METHODS[order.payment_method]) body.method = MOLLIE_METHODS[order.payment_method];
    if (env.apiPublicUrl) body.webhookUrl = `${env.apiPublicUrl}/api/webhooks/mollie`;
    const p = await mollie('/payments', { method: 'POST', body: JSON.stringify(body) });
    return { provider, providerPaymentId: p.id, checkoutUrl: p._links.checkout.href, status: p.status };
  }
  if (provider === 'test') {
    const id = `tst_${newToken(9)}`;
    return { provider, providerPaymentId: id, checkoutUrl: `${env.publicUrl}/testbetaling/${id}?t=${order.access_token}`, status: 'open' };
  }
  throw new Error('Geen betaalprovider geconfigureerd (MOLLIE_API_KEY ontbreekt).');
}

/** Always fetch the status from the provider (webhooks carry only an id → forged calls do nothing). */
export async function fetchPaymentStatus(providerPaymentId: string, db: Db = pool): Promise<{ status: PayStatus; method: string | null; raw: any }> {
  const row = await one<any>(`SELECT provider, status FROM payments WHERE provider_payment_id = $1`, [providerPaymentId], db);
  if (!row) throw new Error('Onbekende betaling');
  if (row.provider === 'mollie') {
    const p = await mollie(`/payments/${encodeURIComponent(providerPaymentId)}`);
    const status: PayStatus = p.status === 'authorized' ? 'paid' : p.status === 'pending' ? 'open' : p.status;
    return { status, method: p.method ?? null, raw: { status: p.status, method: p.method, amountRefunded: p.amountRefunded } };
  }
  return { status: row.status, method: 'test', raw: { status: row.status } };
}

export async function refundPayment(providerPaymentId: string, amountCents: number, description: string, db: Db = pool) {
  const row = await one<any>(`SELECT provider FROM payments WHERE provider_payment_id = $1`, [providerPaymentId], db);
  if (!row) throw new Error('Onbekende betaling');
  if (row.provider === 'mollie') {
    await mollie(`/payments/${encodeURIComponent(providerPaymentId)}/refunds`, {
      method: 'POST', body: JSON.stringify({ amount: money(amountCents), description }),
    });
  } else if (env.isProd) {
    throw new Error('Testbetalingen kunnen in productie niet worden terugbetaald.');
  }
  await q(`UPDATE payments SET refunded_cents = refunded_cents + $2, updated_at = now() WHERE provider_payment_id = $1`, [providerPaymentId, amountCents], db);
}
