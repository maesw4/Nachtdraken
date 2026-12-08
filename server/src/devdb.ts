// Local development database: real PostgreSQL binaries via embedded-postgres.
// Production uses any managed PostgreSQL via DATABASE_URL (see docs/04-deployment.md).
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '../../.data/pg');
const pg = new EmbeddedPostgres({
  databaseDir: dir,
  user: 'nachtdraken',
  password: 'nachtdraken',
  port: 5433,
  persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
});

const fresh = !existsSync(path.join(dir, 'PG_VERSION'));
if (fresh) await pg.initialise();
await pg.start();
for (const name of ['nachtdraken', 'nachtdraken_test']) {
  try { await pg.createDatabase(name); } catch { /* exists */ }
}
console.log('PostgreSQL draait op localhost:5433 (Ctrl+C om te stoppen)');
const stop = async () => { await pg.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
