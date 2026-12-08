// Local preview of the whole stack without a Supabase project (for manual QA on this machine only):
// fresh database with schema + seed, shop open 24/7, a test admin account, then the Supabase test gateway.
// Run:  npm run harness:dev     then start the web app with  npm run web:harness
// Test-only login for the beheerpaneel (never used anywhere else): see HARNESS_ADMIN below.
import pg from 'pg';
import { resetDb, DB_URL } from './reset-db.mjs';

export const HARNESS_ADMIN = { email: 'beheer@nachtdraken.test', password: 'lokaal-test-beheer-1' };

await resetDb({ seed: true, quiet: true });
const gw = await import('./gateway.mts');
await gw.startGateway();
const db = new pg.Client(DB_URL);
await db.connect();
await db.query(`update business_settings set value = jsonb_set(value, '{days}', (select jsonb_agg(jsonb_build_object('day', d, 'open', '00:00', 'close', '23:59', 'closed', false)) from generate_series(0,6) d)) || '{"lastOrderMinutesBeforeClose":0}' where key = 'hours'`);
const r = await fetch(`${gw.BASE}/auth/v1/admin/users`, { method: 'POST', headers: { authorization: `Bearer ${gw.SERVICE_KEY}`, 'content-type': 'application/json' },
  body: JSON.stringify({ ...HARNESS_ADMIN, email_confirm: true, app_metadata: { staff: true }, user_metadata: { name: 'Beheerder (test)' } }) });
const u = await r.json();
await db.query(`insert into admin_users (user_id, role) values ($1, 'admin') on conflict do nothing`, [u.id]);
await db.query(`update profiles set full_name = 'Beheerder (test)' where id = $1`, [u.id]);
await db.end();
console.log(`Supabase test gateway ready on ${gw.BASE}`);
