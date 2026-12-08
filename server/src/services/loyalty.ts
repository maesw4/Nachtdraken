// Points ledger. Every movement is a row in points_transactions with a unique idempotency key,
// and customers.points_balance is updated in the SAME transaction under a row lock.
import type { PoolClient } from 'pg';
import { one } from '../db.js';
import { conflict } from '../lib/errors.js';
import { logEvent } from './crm.js';

type TxType = 'earn' | 'redeem' | 'redeem_reversal' | 'earn_reversal' | 'adjustment';

export interface PointsMove {
  customerId: string; orderId?: string | null; type: TxType; points: number; description: string;
  key: string; createdBy?: string | null; allowNegativeBalance?: boolean;
}

/** Applies a points movement once. Returns false if this key was already applied (duplicate). */
export async function applyPoints(c: PoolClient, m: PointsMove): Promise<boolean> {
  if (m.points === 0) return false;
  const cust = await one<{ points_balance: number }>(`SELECT points_balance FROM customers WHERE id = $1 FOR UPDATE`, [m.customerId], c);
  if (!cust) throw new Error('customer not found');
  const exists = await one(`SELECT 1 FROM points_transactions WHERE idempotency_key = $1`, [m.key], c);
  if (exists) return false;
  const next = cust.points_balance + m.points;
  if (next < 0 && !m.allowNegativeBalance) throw conflict('Onvoldoende spaarpunten.', 'insufficient_points');
  await c.query(
    `INSERT INTO points_transactions (customer_id, order_id, type, points, description, idempotency_key, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [m.customerId, m.orderId ?? null, m.type, m.points, m.description, m.key, m.createdBy ?? null]);
  await c.query(`UPDATE customers SET points_balance = $2, updated_at = now() WHERE id = $1`, [m.customerId, next]);
  await logEvent(c, m.customerId, 'punten', `${m.points > 0 ? '+' : ''}${m.points} punten — ${m.description}`, { orderId: m.orderId, type: m.type });
  return true;
}

/** Reverse a previous movement identified by its key (no-op if it never happened or was already reversed). */
export async function reversePoints(c: PoolClient, originalKey: string, reversalType: TxType, description: string, createdBy?: string | null) {
  const orig = await one<{ customer_id: string; order_id: string | null; points: number }>(
    `SELECT customer_id, order_id, points FROM points_transactions WHERE idempotency_key = $1`, [originalKey], c);
  if (!orig) return false;
  return applyPoints(c, {
    customerId: orig.customer_id, orderId: orig.order_id, type: reversalType, points: -orig.points,
    description, key: `${originalKey}:reversed`, createdBy,
    // Taking back earned points may push a balance below zero if they were already spent;
    // a negative balance blocks redemptions until it is earned back.
    allowNegativeBalance: reversalType === 'earn_reversal',
  });
}
