// Points ledger tests against a real PostgreSQL database.
// Uses TEST_DATABASE_URL, default: the dev embedded server's `nachtdraken_test` database (npm run db:start).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://nachtdraken:nachtdraken@localhost:5433/nachtdraken_test';
process.env.DISABLE_WORKERS = '1';
const { pool, tx, one } = await import('../src/db.js');
const { migrate } = await import('../src/migrate.js');
const { applyPoints, reversePoints } = await import('../src/services/loyalty.js');

let customerId = '';
const balance = async () => (await one<{ points_balance: number }>('SELECT points_balance FROM customers WHERE id = $1', [customerId]))!.points_balance;

before(async () => {
  await migrate();
  customerId = (await one<{ id: string }>(`INSERT INTO customers (email, name, is_guest) VALUES ($1, 'Test', false) RETURNING id`, [`ledger-${Date.now()}@example.test`]))!.id;
});
after(async () => { await pool.end(); });

test('the same idempotency key is applied only once', async () => {
  const key = `earn:test-${customerId}`;
  assert.equal(await tx((c) => applyPoints(c, { customerId, type: 'earn', points: 100, description: 'test', key })), true);
  assert.equal(await tx((c) => applyPoints(c, { customerId, type: 'earn', points: 100, description: 'test', key })), false);
  assert.equal(await balance(), 100);
});

test('redeeming more than the balance is refused', async () => {
  await assert.rejects(tx((c) => applyPoints(c, { customerId, type: 'redeem', points: -150, description: 'te veel', key: `redeem:too-much-${customerId}` })), /Onvoldoende/);
  assert.equal(await balance(), 100);
});

test('concurrent redemptions cannot overdraw the balance', async () => {
  const attempt = (i: number) => tx((c) => applyPoints(c, { customerId, type: 'redeem', points: -80, description: 'race', key: `redeem:race-${i}-${customerId}` }));
  const results = await Promise.allSettled([attempt(1), attempt(2), attempt(3)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(await balance(), 20);
});

test('reversal happens once and restores the balance', async () => {
  const key = `redeem:race-1-${customerId}`;
  const exists = await one('SELECT 1 FROM points_transactions WHERE idempotency_key = $1', [key]);
  const winner = exists ? key : (await one<{ idempotency_key: string }>(`SELECT idempotency_key FROM points_transactions WHERE customer_id = $1 AND type = 'redeem'`, [customerId]))!.idempotency_key;
  assert.equal(await tx((c) => reversePoints(c, winner, 'redeem_reversal', 'terug')), true);
  assert.equal(await tx((c) => reversePoints(c, winner, 'redeem_reversal', 'terug')), false);
  assert.equal(await balance(), 100);
});

test('reversing earned points may go negative (points already spent)', async () => {
  await tx((c) => applyPoints(c, { customerId, type: 'redeem', points: -100, description: 'alles op', key: `redeem:all-${customerId}` }));
  await tx((c) => reversePoints(c, `earn:test-${customerId}`, 'earn_reversal', 'terugbetaling'));
  assert.equal(await balance(), -100);
  const sum = (await one<{ s: number }>('SELECT sum(points)::int s FROM points_transactions WHERE customer_id = $1', [customerId]))!.s;
  assert.equal(sum, -100, 'balance always equals the ledger sum');
});
