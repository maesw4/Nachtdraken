# NACHTDRAKEN — Backend architecture

The website is a static React app (Vite) hosted on Vercel. The whole backend runs on **Supabase**:

- Postgres for data and business rules.
- Auth for customer and staff accounts.
- Storage for images.
- Edge Functions (Deno) for everything that writes or needs a secret.

There is no other server. The old `server/` folder (Node/Hono + its own Postgres) is the **legacy** backend the site used before; it is not deployed.

```
Browser (React, VITE_SUPABASE_URL + publishable key only)
  ├── reads ──────────► PostgREST RPC functions (get_home, list_products, my_orders, …) — RLS applies
  ├── sign-in/up ─────► Supabase Auth (e-mail + password, e-mail confirmation, password reset)
  ├── image upload ───► Supabase Storage (bucket policies: staff only)
  └── every write ────► Edge Functions (/functions/v1/<name>) ──► Postgres (transactions, as owner)
                                       │                    ├──► Mollie API (payments, refunds)
                                       │                    ├──► Resend API (e-mail)
                                       │                    └──► PDOK Locatieserver (address check)
Mollie ── webhook ───► payment-webhook
pg_cron ── x-cron-secret ──► scheduled-jobs, abandoned-cart
```

## 1. Principles

| Rule | How it is enforced |
|---|---|
| The browser never writes business tables. | `revoke all` on every table for `anon` and `authenticated`. The only grant is `update (full_name, theme)` on the user's own `profiles` row. |
| The browser reads only what it may see. | RLS is enabled on **every** table in `public`. Policies are in the initial schema migration, §9. |
| Roles are never taken from the browser. | Roles come only from the `admin_users` table, which only an admin (or the SQL editor) can fill. JWT claims, `user_metadata` and request bodies are ignored for roles. Covered by a test: a sign-up with `role: 'admin'` in its metadata is still a customer. |
| Prices are never taken from the browser. | `create-order` recalculates every line from the database inside the order transaction. |
| Money is exact. | Integer euro cents (`*_cents`, `integer`). No floats anywhere in money paths. |
| Secrets stay on the server. | `SUPABASE_SERVICE_ROLE_KEY`, `MOLLIE_API_KEY`, `RESEND_API_KEY` and `CRON_SECRET` exist only as Edge Function secrets. The browser bundle gets `VITE_SUPABASE_URL` and the publishable key only (checked: no secret names or values in `web/dist`). |
| Double submissions are harmless. | Idempotency keys (`x-idempotency-key`), unique constraints, row locks and dedupe keys; see §5. |

## 2. Data model (`supabase/migrations/20261208120000_initial_schema.sql`)

The schema has 40 tables. Every table has a UUID or bigserial key, `created_at`, and `updated_at` maintained by a trigger where rows change.

- **Accounts:**
  - `profiles`: one per Auth user, created by trigger.
  - `admin_users`: staff and admin roles; the only source of truth for permissions.
  - `customers`: the CRM profile. A guest has no `user_id`; a registered customer has one. It stores consent with a timestamp and source, plus an unsubscribe token.
  - `customer_notes`, `customer_events`, `addresses`.
- **Catalogue:**
  - `product_categories` (with an `alcohol`/`tobacco` restriction), `products`, `product_images` (Storage bucket + path), `bundle_items`.
  - `price_history` and `inventory_movements`, both filled by triggers.
- **Commerce:**
  - `shopping_carts` and `cart_items`, server-side and identified by a random token.
  - `discount_codes`, `discount_redemptions`, `promotions`.
- **Homepage merchandising** (`20261211120000_homepage_merchandising.sql`, managed under /beheer/homepage):
  - `promotions`: the campaign banners, with `eyebrow`, `theme` and `product_ids` (the packshots that form the banner composition).
  - `collections`: occasion collections (Filmavond, Gameavond, …), an ordered `product_ids` list, shown at `/collectie/<slug>`.
  - `home_sections`: the product rails and the occasions block on the homepage, in admin-chosen order (`kind`: popular, deals, new, again, bundles, categories, products, collection, occasions).
- **Loyalty:** `loyalty_accounts` (balance), `loyalty_transactions` (the ledger), `loyalty_rewards`, `loyalty_redemptions` (personal vouchers).
- **Delivery:** `delivery_zones` (distance bands with fee and minimum order), `postcode_rules`, `delivery_settings`.
- **Orders:**
  - `orders`: snapshots of the address, totals and customer name/e-mail; unique `number`, e.g. `ND2612-1001`.
  - `order_items`: snapshots of name, unit, price, deposit and points.
  - `order_status_history`, `order_notes` (internal).
  - `payments`, `payment_webhook_events`.
- **Communication:** `email_templates`, `email_automations`, `email_logs` (queue and history), `support_tickets`, `support_messages`.
- **System:** `business_settings` (key/jsonb), `audit_logs`, `rate_limits`, `reviews`, `faqs`.

### Loyalty ledger

All balance changes go through two SECURITY DEFINER functions that browsers cannot execute: `apply_points(customer, delta, type, idempotency_key, …)` and `reverse_points`.

- `loyalty_transactions.idempotency_key` is **unique**, so the same event (for example `earn:<orderId>` or `refund:<id>:<amount>`) can never be booked twice.
- `apply_points` locks the `loyalty_accounts` row (`for update`) and raises `insufficient_points` when the balance would go below zero. Redeeming more than the balance therefore fails, also for two redemptions at the same moment (tested with concurrent requests). The only exception is a refund that takes back earned points which were already spent: that may leave a negative balance instead of losing the movement.
- Points are earned only by `award_order_points`, which runs **after confirmed payment** (setting `loyalty.awardOn = 'paid'`, the default) or after delivery (`'delivered'`). Unpaid, failed or cancelled orders earn nothing.
- Cancellation reverses the points earned on the order and returns the points spent on its voucher. A partial refund reverses points pro rata.
- Every movement has a row: `type`, `points`, `balance_after`, `order_id`, `description` and `created_by` for manual adjustments by staff.

### Orders and payments

1. `create-order` locks the cart row (`for update`), checks the opening hours, delivery area, minimum order, stock, age-restricted items, discount code and voucher, and recalculates totals.
2. Still in the same transaction, it creates the `orders`, `order_items` and `payments` rows and reserves stock and the code/voucher. Then it creates the Mollie payment.
3. The order waits in `awaiting_payment`.
4. `payment-webhook` receives only a payment ID. It **fetches the real status from Mollie** with the secret key (Mollie webhooks are not signed), locks the payment row, and moves the order forward once.
5. On `paid`, the order becomes `new`: points are awarded and the confirmation e-mails are queued, each with a dedupe key. On failure or expiry, stock, code and voucher are released.
6. Status flow, enforced server-side: `new → preparing → ready → out_for_delivery → delivered`. Each step is recorded in `order_status_history` and e-mails the customer. There is **no live driver tracking**: the order page shows the real statuses and the expected time, and says so.

## 3. Read API (RPC, initial schema migration §8)

| Function | Who | Security |
|---|---|---|
| `get_public_config`, `get_home`, `get_collection`, `list_products`, `get_product`, `search_suggest`, `get_image_credits` | everyone | SECURITY DEFINER. Returns only active, public catalogue and content (no tobacco, no hidden or deleted items). |
| `get_me` | everyone | The current user (or null), with `isStaff`/`isAdmin` computed from `admin_users`. |
| `my_orders`, `my_account_stats`, `my_points`, `my_addresses` | signed in | SECURITY INVOKER, so **RLS applies**: a customer can only ever get their own rows. |

## 4. Edge Functions (`supabase/functions/`)

All functions share `_shared/http.ts`:

- CORS allow-list: `SITE_URL` plus `ALLOWED_ORIGINS`.
- Auth: the Bearer token is verified with Supabase Auth, then the role is looked up in `admin_users`. The result is cached 30 s per worker, so a revoked staff member loses access within 30 s.
- zod validation with Dutch messages.
- Errors use uniform JSON `{ error, code, details }` with the right status code (400/401/403/404/409/422/429). A 500 never contains internals.
- Logging: method, path and error message only; no bodies or personal data.
- Rate limits are stored in Postgres (`rate_limits`), so they work across workers.

`verify_jwt` is off for every function (see `supabase/config.toml`). Each function authorises the caller itself, because public functions (cart, checkout, webhook) must work without a session.

| Function | Access | Purpose |
|---|---|---|
| `cart` | public (cart token) | Server-side cart, discount code, reward voucher, address preview with totals |
| `create-order` | public | Checkout (idempotent per `x-idempotency-key`) + payment start; `GET /availability` |
| `create-payment` | order owner / guest token | Restart the payment of an unpaid order |
| `payment-webhook` | Mollie | Payment status → order; replays are harmless |
| `test-payment` | only when `ALLOW_TEST_PAYMENTS=true` and no Mollie key | Clearly labelled fake payment page for staging |
| `get-order` | owner, staff, guest with token or matching e-mail (rate limited) | Order status page |
| `calculate-loyalty-points` | public `/preview`; staff `/award` (idempotent) | Points calculation on the server |
| `redeem-loyalty-points` | customer | Points → personal voucher; `/cancel` returns points |
| `validate-delivery-area` | public (rate limited) | PDOK address check → zone, fee, minimum, ETA |
| `account` | customer | Profile, theme, password, addresses, reorder, review, export (GDPR), delete account (GDPR), unsubscribe (also one-click without login) |
| `create-support-ticket` | public (honeypot + rate limit) | Contact form → ticket + e-mails |
| `manage-order-status` | staff | Status, ID check, cancel (with refund), internal notes |
| `refund-order` | admin | (Partial) refund via Mollie; points reversed pro rata; idempotent |
| `send-order-confirmation` / `send-order-update` | staff | Resend confirmation / status e-mail, personal message |
| `send-marketing-email` | admin | Campaign to a segment; only opted-in customers; `dryRun`; idempotent |
| `abandoned-cart` | cron secret / staff | Reminder (only with marketing consent) |
| `scheduled-jobs` | cron secret / staff | `emails` (queue), `expire` (unpaid orders), `daily` (reactivation, birthdays, cleanup) |
| `admin-management` | staff (admin for config/money/destructive) | Dashboard, catalogue, orders, CRM, points adjustments, discount codes, rewards, zones, postcode rules, banners, FAQ, reviews, settings, e-mail templates and log, support, staff accounts, audit log |

## 5. Duplicate protection

| Action | Protection |
|---|---|
| Checkout | `x-idempotency-key` per attempt (unique `orders.idempotency_key`); cart row lock |
| Payment webhook | Payment row lock; order moves forward only once; `payment_webhook_events` log |
| Points | Unique `idempotency_key` in the ledger (`earn:`, `reverse:`, `refund:`, `adjust:`, `redeem:`) |
| Refund | `x-idempotency-key` → the same result is returned, no second Mollie refund |
| Campaign | `x-idempotency-key` / campaign id; one `email_logs` row per recipient (unique dedupe key) |
| Transactional e-mail | `email_logs.dedupe_key` unique (`order_confirmation:<id>`, `status:<id>:<status>`, …) |
| Discount code / voucher | Reserved in the order transaction; released on failure, expiry or cancellation |

## 6. Storage

There are four **public-read** buckets: `product-images`, `category-images`, `promotions` and `site-assets`.

- Storage itself enforces a 5–8 MB limit and allows only `image/webp`, `png`, `jpeg` and `avif`. SVG is not allowed (script risk).
- Policies on `storage.objects`: insert, update and delete are allowed only when `public.is_staff()`; customers and anonymous visitors are refused.
- The admin panel prepares images in the browser before upload: it trims white borders, resizes (products and categories to at most 900×900 px, banners and site images to 1600 px) and converts to WebP.
- It then uploads directly to Storage and saves the public URL with the product. `admin-management` accepts only URLs from this project's Storage or the site's own paths.
- The shop reads the URL from the database, so a new image is visible on the next page load. A replaced file is removed from Storage.

## 7. E-mail (Resend)

- Every e-mail is first written to `email_logs` (the queue). It is sent right away in the background (`sendSoon`); `scheduled-jobs?job=emails` retries anything still queued every minute.
- Without `RESEND_API_KEY` the status is `logged`: nothing is sent, and the admin panel says so.
- Templates are Dutch, editable in the admin panel, and have a preview and a test send.
- Transactional e-mails: welcome, order confirmation, payment confirmation, status updates, refund, support received, staff alert.
- **Marketing** (campaigns, abandoned cart, reactivation, birthday):
  - Requires explicit opt-in (`marketing_consent`, stored with time and source; the checkbox is never pre-ticked).
  - Consent is re-checked right before sending.
  - Every message has a personal unsubscribe link plus `List-Unsubscribe` / `List-Unsubscribe-Post` (one-click) headers.
  - Unsubscribing works without logging in.
- Supabase Auth e-mails (confirmation, password reset, e-mail change) use the Dutch templates in `supabase/templates/`.

## 8. Scheduled work

`supabase/cron.sql` sets up pg_cron with pg_net. The project URL and `cron_secret` are read from **Vault**, never stored in SQL. Jobs:

- every minute: e-mail queue
- every 5 minutes: expire unpaid orders
- daily: reactivation, birthdays, cleanup
- every 30 minutes: abandoned carts

## 9. Frontend integration

`web/src/lib/api.ts` keeps the old `api.get('/path')` interface the pages already used, and routes each call to:

- an RPC (reads),
- Supabase Auth,
- Storage, or
- an Edge Function.

So the design and pages did not change. The cart token is the only thing in `localStorage` besides the Supabase session and the theme. Nothing critical (prices, points, roles, orders) lives in the browser.
