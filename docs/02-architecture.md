# 02 — Architecture

> **LEGACY.** This document describes the old Node/Hono backend in `server/`. The live backend is Supabase: see `BACKEND_ARCHITECTURE.md`.

## Overview

```
web/      React 19 + TypeScript + Vite + Tailwind v4 (storefront + /beheer admin, one SPA)
server/   Node + Hono API, PostgreSQL (pg), zod validation, sharp for images
docs/     research, architecture, legal, deployment
```

In production the server also serves `web/dist` (SPA fallback), so one process and one domain handle everything. Cookies are first-party and there is no CORS.

## Principles

- **The server is the only source of truth.** Prices, discounts, delivery fee, minimum order, points and stock are all calculated in `server/src/services/pricing.ts` (`priceCart`). The frontend only displays them, including the cart, which lives in Postgres (cookie `nd_cart` holds a random token; the DB stores only its hash). localStorage holds just one UI preference: the last delivery postcode that was checked.
- **Money** is stored as integer cents. **Time** is stored as `timestamptz` and shown in `Europe/Amsterdam`.
- **Every state change runs in a transaction** with row locks where races are possible (stock, points balance, discount-code usage).
- **Idempotency.** Each points movement has a unique `idempotency_key` (`earn:<order>`, `redeem:<order>`, `<key>:reversed` …). Emails have a `dedupe_key`. Payment webhooks are safe to replay.

## Main flows

### Checkout
1. `POST /api/checkout` validates the input (zod), opening hours, address (PDOK) and delivery zone.
2. Inside one transaction it then:
   - re-prices the cart with `FOR UPDATE`;
   - checks 18+ rules;
   - creates the order and its lines (snapshots of name and price);
   - reserves stock;
   - records discount-code use;
   - deducts reward points.
3. It creates the payment (Mollie, or the dev-only test provider) and returns `checkoutUrl`.
4. The webhook or test page calls `applyPaymentStatus`:
   - **paid** → status `new`, ETA set, cart cleared, confirmation email queued.
   - **failed / expired / canceled** → `payment_failed`, stock and code released, points reversed.
   - A late "paid" after a failure re-reserves everything.
5. Orders left unpaid for 45 minutes expire automatically (worker).

### Order status
The flow only moves forward: `new → preparing → ready → out_for_delivery → delivered`, and can be `cancelled` from any active status.
- An order with 18+ items can only be marked **delivered** after an ID check is recorded. If the ID check is refused, the 18+ lines are refunded automatically.
- Points are earned on **delivered**, and only by registered customers.
- A cancellation refunds the payment, releases stock and code, returns redeemed points and reverses earned points.
- A partial refund reverses earned points pro rata.

### Loyalty
`services/loyalty.ts` exposes `applyPoints` and `reversePoints`. `customers.points_balance` is updated in the same transaction as the ledger row, under a row lock.
- Redemptions can never make the balance negative.
- Reversing already-spent *earned* points may push the balance below zero. That blocks redemptions until it is earned back.

### CRM / guest identification
- Every order belongs to a `customers` row. Guests get one guest profile per e-mail address (`customers_guest_email_uq`).
- A registered account is **not** merged with guest profiles automatically. Only after the account holder verifies the e-mail address are guest profiles with that address merged into the account (`linkVerifiedGuestProfile`, `merged_into`). Unrelated records are never joined on name or phone.
- Segments are computed live from the `customer_stats` view, with thresholds set in the admin panel.

### Email
- `queueEmail` renders a template (`email_templates`, editable in the admin panel) and writes it to `email_messages`.
- A worker sends queued mail through Resend, retrying with backoff. Without an API key, the status becomes `logged`: nothing is sent, but the mail is visible in the admin email log.
- Marketing templates are skipped without consent and always carry an unsubscribe link (`/afmelden?t=…`).

### Delivery area
- PDOK Locatieserver (the free Dutch government geocoder) resolves postcode and house number to coordinates.
- `coverageFor` applies distance rings (`delivery_zones`: fee, minimum, ETA) plus per-PC4 allow/deny rules.
- Coverage is checked again at checkout.
- There is no live courier tracking; see 04-deployment.md for the extension point.

### Theming
- Colours are CSS variables (`--nd-*`) mapped to Tailwind tokens in `web/src/index.css`. The `.dark` and `.light` classes switch them, and `.light` can also be used as an island (for example the yellow loyalty block).
- Dark is the default. An inline script in `index.html` sets the class before first paint, so there is no flash of the wrong theme.
- Preferences: `nd_thema` (shop) and `nd_thema_beheer` (admin) in localStorage. A logged-in customer's choice is stored in `users.theme` (`PUT /api/account/theme`) and applied on their other devices.
- `web/src/lib/theme.tsx`: `ThemeProvider`, `ThemeToggle` (header, mobile menu, admin sidebar) and `ThemeChoice` (account settings).

### Product images
- Every product photo is shown in a `ProductImage` tile: a square, `object-contain` with fixed padding, a soft spotlight and a drop shadow in dark mode.
- Uploads (`POST /api/admin/uploads`) are re-encoded to WebP. Uniform borders (a white studio background) are trimmed and alpha is kept, max 900 px.
- The admin preview shows the photo on both themes before you save. Nothing is public until *Opslaan*.
- Credit fields: `image_credit`, `image_source_url` and `image_license`. When filled in, the credit appears under the photo and on `/beeldverantwoording`.
- The admin product list has a *Zonder foto* filter.

## Security

- **Passwords:** scrypt.
- **Sessions:** random token in an httpOnly, SameSite=Lax cookie (Secure in production); only its sha256 is stored.
- **Login:** max 8 failures per 15 minutes per account and IP. Password reset does not reveal whether an account exists.
- **CSRF:** a foreign `Origin` is rejected, and requests without an Origin need the header `x-requested-with: nachtdraken`.
- **Roles:** `customer`, `staff`, `admin`, enforced on the server for every admin route.
  - Admin-only: settings, refunds, points corrections, campaigns, staff, pricing resources.
  - Every admin mutation is written to `audit_log`.
- **Rate limits** (stored in Postgres) on checkout, contact, register, login and the delivery check.
- **Uploads:** re-encoded to WebP with sharp, which strips metadata and rejects non-images.
- **Guest order pages** need the random `access_token` from the confirmation link.
- **Secrets** live only in server env vars and never in frontend code.

## Data model (main tables)

| Area | Tables |
|---|---|
| Accounts | `users`, `sessions`, `auth_tokens`, `login_attempts` |
| CRM | `customers`, `addresses`, `customer_notes`, `customer_events`, view `customer_stats` |
| Catalogue | `categories`, `products`, `bundle_items`, `price_history` (Omnibus) |
| Cart / orders | `carts`, `cart_items`, `orders`, `order_items`, `order_status_history`, `order_notes`, `payments` |
| Promotions | `discount_codes`, `discount_redemptions`, `loyalty_rewards`, `points_transactions` |
| Delivery | `delivery_zones`, `postcode_rules` |
| Content | `settings` (JSON per section), `banners`, `faqs`, `reviews` |
| Email | `email_templates`, `email_messages` |
| Support | `support_tickets`, `support_messages` |
| Ops | `audit_log`, `rate_limits`, `schema_migrations` |

## Tests

- `npm test` runs the unit tests (opening hours across midnight, postcode validation, age calculation, segments, email escaping) and the ledger tests against Postgres (idempotency, overdraft, concurrent redemptions, reversals).
- `node server/test/e2e-api.mjs .dev-credentials` runs the full API scenario (81 checks): guest checkout with test payment, admin status flow, registration and verification-based CRM linking, earning and redeeming points, failed payment, cancellation with refund, reorder, review moderation, support ticket, product and code CRUD, and authorization and CSRF checks.
