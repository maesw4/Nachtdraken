// Usage: npm -w server run create-admin -- <email> <password> "<name>"
import { one, pool } from './db.js';
import { hashPassword } from './lib/security.js';
import { migrate } from './migrate.js';

const [email, password, name = 'Beheerder'] = process.argv.slice(2);
if (!email || !password || password.length < 10) {
  console.error('Gebruik: create-admin <e-mail> <wachtwoord (min. 10 tekens)> "<naam>"');
  process.exit(1);
}
await migrate();
const hash = await hashPassword(password);
const r = await one(`INSERT INTO users (email, password_hash, name, role, email_verified_at) VALUES ($1,$2,$3,'admin', now())
                     ON CONFLICT (lower(email)) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin', disabled = false RETURNING id`, [email, hash, name]);
console.log(`Beheerder ${email} klaar (id ${r.id}).`);
await pool.end();
