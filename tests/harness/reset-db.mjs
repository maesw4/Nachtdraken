// TEST HARNESS: (re)creates a throw-away database that looks like a fresh Supabase project, then runs
// every file in supabase/migrations/ in order, each in its own transaction (as the Supabase CLI / GitHub integration
// does). The first migration is applied twice to prove it is re-runnable. Usage: node tests/harness/reset-db.mjs
import pg from 'pg';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const ADMIN_URL = process.env.HARNESS_ADMIN_URL ?? 'postgres://nachtdraken:nachtdraken@localhost:5433/postgres';
export const DB_NAME = process.env.HARNESS_DB ?? 'nd_supabase';
export const DB_URL = ADMIN_URL.replace(/\/[^/]*$/, `/${DB_NAME}`);

export async function resetDb({ seed = false, quiet = false } = {}) {
  const admin = new pg.Client(ADMIN_URL);
  await admin.connect();
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [DB_NAME]);
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();
  const c = new pg.Client(DB_URL);
  await c.connect();
  const run = async (file, tx = true) => {
    const t = Date.now();
    const sql = readFileSync(path.join(root, file), 'utf8');
    await c.query(tx ? `begin;\n${sql}\ncommit;` : sql);
    if (!quiet) console.log(`✔ ${file} (${Date.now() - t} ms)`);
  };
  await run('tests/harness/supabase-stub.sql', false);
  const migrations = readdirSync(path.join(root, 'supabase/migrations')).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort();
  if (!migrations.length) throw new Error('no migrations found');
  await run(`supabase/migrations/${migrations[0]}`);
  await run(`supabase/migrations/${migrations[0]}`); // the schema must be re-runnable (as when pasted twice)
  for (const m of migrations.slice(1)) await run(`supabase/migrations/${m}`);
  void seed; // the starter catalogue is a migration now, so it is always applied
  await c.end();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await resetDb({ seed: process.argv.includes('--seed') });
}
