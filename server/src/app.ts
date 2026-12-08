import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { env } from './env.js';
import { HttpError } from './lib/errors.js';
import { csrfMiddleware, sessionMiddleware, type Env } from './lib/http.js';
import { accountRoutes } from './routes/account.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { publicRoutes } from './routes/public.js';

export function buildApp() {
  const app = new Hono<Env>();

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Frame-Options', 'DENY');
    c.header('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
    if (env.isProd) c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  });

  app.use('/api/*', sessionMiddleware);
  app.use('/api/*', csrfMiddleware);
  app.use('/api/*', async (c, next) => { await next(); c.header('Cache-Control', 'no-store'); });

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.route('/api/auth', authRoutes);
  app.route('/api/account', accountRoutes);
  app.route('/api/admin', adminRoutes);
  app.route('/api', publicRoutes);
  app.all('/api/*', (c) => c.json({ error: 'Niet gevonden.' }, 404));

  // Uploaded images
  app.use('/uploads/*', serveStatic({ root: path.relative(process.cwd(), path.dirname(env.uploadDir)) || '.', onFound: (_p, c) => { c.header('Cache-Control', 'public, max-age=31536000, immutable'); } }));

  // Built storefront (production). In development Vite serves the frontend and proxies /api.
  const dist = path.resolve(import.meta.dirname, '../../web/dist');
  if (existsSync(dist)) {
    const rel = path.relative(process.cwd(), dist);
    app.use('/assets/*', serveStatic({ root: rel, onFound: (_p, c) => { c.header('Cache-Control', 'public, max-age=31536000, immutable'); } }));
    app.use('*', serveStatic({ root: rel }));
    const index = readFileSync(path.join(dist, 'index.html'), 'utf8');
    app.get('*', (c) => c.html(index));
  }

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code, details: err.details }, err.status as any);
    console.error(err);
    return c.json({ error: 'Er ging iets mis aan onze kant. Probeer het opnieuw.' }, 500);
  });
  return app;
}
