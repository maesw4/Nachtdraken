import { existsSync } from 'node:fs';
import path from 'node:path';

const envFile = path.resolve(import.meta.dirname, '../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const isProd = process.env.NODE_ENV === 'production';

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing environment variable ${name}`);
  return v;
}

export const env = {
  isProd,
  port: Number(process.env.PORT ?? 8787),
  databaseUrl: req('DATABASE_URL', isProd ? undefined : 'postgres://nachtdraken:nachtdraken@localhost:5433/nachtdraken'),
  // Public URL of the storefront (used in e-mails and payment redirects)
  publicUrl: req('PUBLIC_URL', isProd ? undefined : 'http://localhost:5173').replace(/\/$/, ''),
  // URL Mollie can reach for webhooks (must be public; use a tunnel in development)
  apiPublicUrl: (process.env.API_PUBLIC_URL ?? '').replace(/\/$/, ''),
  mollieApiKey: process.env.MOLLIE_API_KEY ?? '',
  // The test payment provider is only available outside production AND without a Mollie key.
  allowTestPayments: !isProd && !process.env.MOLLIE_API_KEY,
  resendApiKey: process.env.RESEND_API_KEY ?? '',
  emailFrom: process.env.EMAIL_FROM ?? 'Nachtdraken <bestellingen@nachtdraken.nl>',
  uploadDir: path.resolve(process.env.UPLOAD_DIR ?? path.resolve(import.meta.dirname, '../uploads')),
  cookieSecure: isProd,
  disableWorkers: process.env.DISABLE_WORKERS === '1',
};
