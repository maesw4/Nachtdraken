// TEST HARNESS: (re)creates a throw-away database that looks like a fresh Supabase project, then runs
// supabase/schema.sql (and optionally supabase/seed.sql) exactly as you would paste them in the SQL editor.
// Usage: node tests/harness/reset-db.mjs [--seed]
import pg from 'pg';
import { readFileSync } from 'node:fs';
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
  const run = async (file) => {
    const t = Date.now();
    await c.query(readFileSync(path.join(root, file), 'utf8'));
    if (!quiet) console.log(`✔ ${file} (${Date.now() - t} ms)`);
  };
  await run('tests/harness/supabase-stub.sql');
  await run('supabase/schema.sql');
  await run('supabase/schema.sql'); // must be re-runnable
  if (seed) await run('supabase/seed.sql');
  await c.end();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await resetDb({ seed: process.argv.includes('--seed') });
}
