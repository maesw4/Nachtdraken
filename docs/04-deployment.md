# 04 — Deployment and integrations

> **LEGACY.** This document describes the old Node/Hono backend in `server/`. The live backend is Supabase: see `SUPABASE_SETUP.md` and `VERCEL_DEPLOYMENT.md`.

## Run locally

```bash
npm install
npm run db:start            # embedded PostgreSQL on :5433 (keep it running)
npm -w server run migrate
npm -w server run seed      # starter catalogue + photos, zones, rewards, FAQ (skipped if products exist)
# npm -w server run seed -- --replace-catalog   # dev only: load the starter catalogue over an existing one (old products are soft-deleted)
npm -w server run create-admin -- you@example.com "a-long-password" "Your name"
npm -w server run dev       # API on :8787
npm -w web run dev          # storefront on :5173, admin panel at /beheer
```

Without API keys, everything runs in **test mode**:
- Payments go to a built-in, clearly labelled test page (`/testbetaling/…`). It is only available when `NODE_ENV` is not `production` **and** no Mollie key is set.
- Emails are stored with status "logged" and can be read under *Beheer → E-mails → Verzendlog*.
- The admin dashboard shows a banner while either is still in test mode.

## Environment variables (`server/.env`, see `.env.example`)

| Variable | Required in prod | Purpose |
|---|---|---|
| `NODE_ENV=production` | yes | Turns on secure cookies and disables the test payment provider |
| `DATABASE_URL` | yes | Any PostgreSQL 14+ (e.g. Neon, Supabase, RDS, a managed DB at your host) |
| `PUBLIC_URL` | yes | Shop URL, e.g. `https://nachtdraken.nl` (used in emails and payment redirects) |
| `API_PUBLIC_URL` | yes for Mollie | Public base URL for the Mollie webhook (`/api/webhooks/mollie`). Usually the same as `PUBLIC_URL` |
| `MOLLIE_API_KEY` | yes | `live_…` from my.mollie.com. A `test_…` key gives Mollie's own test environment |
| `RESEND_API_KEY` | yes | Resend API key |
| `EMAIL_FROM` | yes | e.g. `Nachtdraken <bestellingen@nachtdraken.nl>`. Verify the domain in Resend (SPF, DKIM, DMARC DNS records) |
| `UPLOAD_DIR` | recommended | Persistent disk for product and banner images |
| `PORT` | no | Default 8787 |
| `DISABLE_WORKERS=1` | no | Only for extra instances. Exactly one instance should run the workers (email, expiry, abandoned carts) |

## Production build

```bash
npm install && npm run build      # builds web/dist and server/dist
NODE_ENV=production node server/dist/index.js
```

- The server runs migrations on start and serves the SPA from `web/dist`.
- Put it behind HTTPS (Caddy, nginx or the host's proxy).
- Use any Node 22+ host with a persistent disk, or point `UPLOAD_DIR` at a mounted volume. Good fits: Fly.io, Render, Railway, a VPS.

## Checklist for switching to live

1. `NODE_ENV=production`, with a strong `DATABASE_URL` and backups enabled.
2. Mollie live key, and in the Mollie dashboard enable iDEAL, cards, Apple Pay and Bancontact. Then place one real €1 order and refund it from *Beheer → Bestellingen*.
3. Resend domain verified. Send a test mail from *Beheer → E-mails → Sjabloon → Testmail naar mij*.
4. Under *Beheer → Instellingen*: company details, KvK and VAT number, opening hours.
5. Under *Beheer → Bezorging*: set the starting point (your hub) and check the zones and PC4 rules with "Bezorgcheck testen".
6. Replace the generated product illustrations with real photos (upload them per product).
7. Work through `03-legal.md`.

## Extension points

- **Live courier tracking:** none is built, on purpose. To add it, store the courier's location (e.g. a `deliveries` table fed by a courier app or a partner API such as Stuart or Uber Direct), then show it on `/bestelling/:nummer` only while the status is `out_for_delivery`. Until then the UI shows only real statuses.
- **Other email provider:** implement `send()` in `server/src/services/email.ts` (Postmark, SES and others).
- **Stripe instead of Mollie:** add a provider in `server/src/services/payments.ts` (`createPayment`, `fetchPaymentStatus`, `refundPayment`) plus a webhook route.
- **Maps:** the delivery check uses PDOK (free, no key). A visual zone map can be added with Leaflet + OpenStreetMap tiles and no API key.
