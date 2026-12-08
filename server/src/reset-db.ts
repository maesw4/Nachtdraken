// DEVELOPMENT ONLY: drops and recreates a local database. Usage: tsx src/reset-db.ts [dbname]
import pg from 'pg';
import { env } from './env.js';

if (env.isProd) throw new Error('reset-db is not allowed in production');
const name = process.argv[2] ?? new URL(env.databaseUrl).pathname.slice(1);
if (!/^nachtdraken(_test)?$/.test(name)) throw new Error(`Refusing to reset database "${name}"`);
const url = new URL(env.databaseUrl);
url.pathname = '/postgres';
const c = new pg.Client({ connectionString: url.toString() });
await c.connect();
await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
await c.query(`CREATE DATABASE ${name}`);
await c.end();
console.log(`database ${name} opnieuw aangemaakt`);
