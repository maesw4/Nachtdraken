import { serve } from '@hono/node-server';
import { buildApp } from './app.js';
import { env } from './env.js';
import { migrate } from './migrate.js';
import { startWorkers } from './services/automations.js';
import { activeProvider } from './services/payments.js';
import { emailProviderName } from './services/email.js';

await migrate();
const app = buildApp();
serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`Nachtdraken API op http://localhost:${info.port}`);
  console.log(`  betalingen: ${activeProvider() ?? 'NIET GECONFIGUREERD'} · e-mail: ${emailProviderName()}`);
});
if (!env.disableWorkers) startWorkers();
