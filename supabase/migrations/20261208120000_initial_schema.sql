-- Migration 1 of the NACHTDRAKEN database. Applied automatically by the Supabase GitHub integration on push to
-- the production branch (or by `supabase db push`). Supabase runs every migration in its own transaction.
-- NEVER edit this file after it has been applied: put changes in a new migration (`supabase migration new <name>`).
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
--  NACHTDRAKEN — Supabase database schema
--
--  Applied by the Supabase GitHub integration / `supabase db push`. It can also be pasted into the SQL Editor.
--  It is safe to run again: every object is created with IF NOT EXISTS / OR REPLACE, and
--  policies and triggers are dropped and recreated.
--
--  Conventions
--  • Money is stored as INTEGER EURO CENTS (columns ending in _cents). 1 euro = 100. Integer cents are
--    exact, never floating point, and are what Mollie and the frontend use. Example: € 2,49 → 249.
--  • All timestamps are timestamptz (UTC); the shop's business day is Europe/Amsterdam.
--  • Business logic that changes balances (orders, payments, loyalty points, stock) runs in Edge Functions
--    inside database transactions, or in the SECURITY DEFINER functions below that are NOT callable by
--    browsers. Browsers only get: the read functions in section 8 and the RLS-protected SELECTs in section 9.
--
--  Sections
--   1. Extensions & helpers           6. E-mail, support, audit
--   2. Accounts & roles               7. Triggers & internal functions (loyalty ledger, auth hooks)
--   3. Catalogue & inventory          8. Read API for the website (RPC functions)
--   4. Carts, promotions, loyalty     9. ROW LEVEL SECURITY — grants and policies
--   5. Delivery, orders, payments    10. Storage buckets & policies    11. Default configuration
-- ═══════════════════════════════════════════════════════════════════════════════════════════════


-- ═════════════════════════════ 1. EXTENSIONS & HELPERS ═════════════════════════════
create extension if not exists pgcrypto with schema extensions;

create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ═════════════════════════════ 2. ACCOUNTS & ROLES ═════════════════════════════
-- Every Supabase Auth user gets a profile (created by trigger, section 7).
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  theme text check (theme in ('dark', 'light')),        -- display preference, synced across devices
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Staff and administrators. The ONLY source of truth for dashboard permissions: roles are never read
-- from the JWT or from anything the browser sends. Rows are added by an administrator (admin-management
-- function) or, for the very first admin, by hand in the SQL editor (see SUPABASE_SETUP.md).
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('staff', 'admin')),
  active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- CRM profile. Registered customers have user_id; guest customers (ordering without an account) do not.
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users (id) on delete set null,
  email text not null,
  name text not null default '',
  phone text not null default '',
  birth_date date,
  is_guest boolean not null default true,
  email_verified boolean not null default false,
  marketing_consent boolean not null default false,
  marketing_consent_at timestamptz,
  marketing_consent_source text,
  unsubscribe_token text not null default encode(extensions.gen_random_bytes(18), 'hex') unique,
  merged_into uuid references public.customers (id),
  status text not null default 'actief' check (status in ('actief', 'geblokkeerd')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One guest profile per e-mail address.
create unique index if not exists customers_guest_email_uq on public.customers (lower(email)) where user_id is null and merged_into is null;
create index if not exists customers_email_idx on public.customers (lower(email));

create table if not exists public.customer_notes (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete cascade,
  author_id uuid references auth.users (id) on delete set null,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists customer_notes_idx on public.customer_notes (customer_id, created_at desc);

create table if not exists public.customer_events (
  id bigserial primary key,
  customer_id uuid not null references public.customers (id) on delete cascade,
  type text not null,
  summary text not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists customer_events_idx on public.customer_events (customer_id, created_at desc);

create table if not exists public.addresses (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete cascade,
  label text not null default 'Thuis',
  postcode text not null check (postcode ~ '^[1-9][0-9]{3}[A-Z]{2}$'),
  house_number text not null,
  addition text not null default '',
  street text not null,
  city text not null,
  lat double precision,          -- coordinates (not money): double precision is appropriate
  lng double precision,
  instructions text not null default '',
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists addresses_customer_idx on public.addresses (customer_id);
create unique index if not exists addresses_one_default on public.addresses (customer_id) where is_default;

-- ═════════════════════════════ 3. CATALOGUE & INVENTORY ═════════════════════════════
create table if not exists public.product_categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name text not null,
  description text not null default '',
  color text not null default '#EDEAE3' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  image_url text,
  -- 'alcohol' → 18+ flow; 'tobacco' → never sellable online in NL (blocked everywhere)
  restriction text check (restriction in ('alcohol', 'tobacco')),
  sort integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text not null default '',
  category_id uuid references public.product_categories (id) on delete set null,
  price_cents integer not null check (price_cents >= 0),
  promo_price_cents integer check (promo_price_cents >= 0),
  promo_starts_at timestamptz,
  promo_ends_at timestamptz,
  deposit_cents integer not null default 0 check (deposit_cents >= 0),     -- statiegeld
  unit_label text not null default '',
  unit_price_label text not null default '',
  points integer not null default 0 check (points >= 0),
  image_url text,                -- cached copy of the primary product_images.url (kept in sync by trigger)
  stock integer check (stock is null or stock >= 0),   -- NULL = stock not tracked
  available boolean not null default true,
  age_restricted boolean not null default false,
  is_bundle boolean not null default false,
  featured boolean not null default false,
  is_new boolean not null default false,
  tags text[] not null default '{}',
  sort integer not null default 0,
  deleted_at timestamptz,        -- soft delete: order history keeps referring to the product
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint products_promo_lower check (promo_price_cents is null or promo_price_cents < price_cents),
  constraint products_promo_window check (promo_starts_at is null or promo_ends_at is null or promo_starts_at < promo_ends_at)
);
create index if not exists products_cat_idx on public.products (category_id) where deleted_at is null;
create index if not exists products_name_idx on public.products (lower(name));

-- Product photos. Files live in Supabase Storage (bucket product-images) or, for the starter catalogue,
-- in the website's /catalog folder. Provenance (credit/licence) is shown on the product page.
create table if not exists public.product_images (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id) on delete cascade,
  url text not null,
  storage_bucket text,
  storage_path text,
  alt text not null default '',
  credit text not null default '',
  source_url text not null default '' check (source_url = '' or source_url ~ '^https?://'),
  license text not null default '',
  width integer,
  height integer,
  is_primary boolean not null default true,
  sort integer not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists product_images_product_idx on public.product_images (product_id);
create unique index if not exists product_images_one_primary on public.product_images (product_id) where is_primary;

create table if not exists public.bundle_items (
  bundle_id uuid not null references public.products (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  qty integer not null default 1 check (qty > 0),
  primary key (bundle_id, product_id),
  check (bundle_id <> product_id)
);

-- EU Omnibus rule: a "van"-price must be the lowest price of the last 30 days.
create table if not exists public.price_history (
  id bigserial primary key,
  product_id uuid not null references public.products (id) on delete cascade,
  price_cents integer not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists price_history_idx on public.price_history (product_id, created_at desc);

-- Every stock change, written by trigger (section 7). reason: order | order_release | admin | correction
create table if not exists public.inventory_movements (
  id bigserial primary key,
  product_id uuid not null references public.products (id) on delete cascade,
  change integer not null,
  stock_after integer,
  reason text not null default 'admin',
  order_id uuid,
  note text not null default '',
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists inventory_movements_idx on public.inventory_movements (product_id, created_at desc);

-- ═════════════════════════════ 4. CARTS, PROMOTIONS, LOYALTY ═════════════════════════════
create table if not exists public.discount_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  description text not null default '',
  kind text not null check (kind in ('percent', 'fixed', 'free_delivery')),
  value integer not null default 0 check (value >= 0),     -- percent (1-100) or cents
  min_order_cents integer not null default 0 check (min_order_cents >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  max_uses integer check (max_uses is null or max_uses > 0),
  max_uses_per_customer integer check (max_uses_per_customer is null or max_uses_per_customer > 0),
  first_order_only boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind <> 'percent' or value between 1 and 100)
);
create unique index if not exists discount_codes_code_uq on public.discount_codes (upper(code));

-- Homepage banners / campaigns (public when active and within their window).
create table if not exists public.promotions (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  subtitle text not null default '',
  cta_label text not null default '',
  cta_href text not null default '/winkel' check (cta_href ~ '^/[^\s]*$' or cta_href ~ '^https://'),
  image_url text,
  theme text not null default 'nacht' check (theme in ('nacht', 'vuur', 'gloed', 'maan')),
  discount_code_id uuid references public.discount_codes (id) on delete set null,
  active boolean not null default true,
  sort integer not null default 0,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.loyalty_rewards (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  points_cost integer not null check (points_cost > 0),
  discount_cents integer not null check (discount_cents > 0),
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One account per customer. balance is only changed by public.apply_points() (section 7), in the same
-- transaction as the ledger row, under a row lock.
create table if not exists public.loyalty_accounts (
  customer_id uuid primary key references public.customers (id) on delete cascade,
  balance integer not null default 0,           -- may go below 0 only when earned points of a refunded order were already spent
  lifetime_earned integer not null default 0,
  updated_at timestamptz not null default now()
);

-- Points ledger. idempotency_key makes every movement unique (e.g. 'earn:<order>'), which prevents
-- duplicate awards from repeated webhooks or double clicks.
create table if not exists public.loyalty_transactions (
  id bigserial primary key,
  customer_id uuid not null references public.customers (id) on delete cascade,
  order_id uuid,
  redemption_id uuid,
  type text not null check (type in ('earn', 'redeem', 'redeem_reversal', 'earn_reversal', 'adjustment', 'welcome')),
  points integer not null check (points <> 0),
  balance_after integer not null,
  description text not null,
  idempotency_key text not null unique,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists loyalty_tx_customer_idx on public.loyalty_transactions (customer_id, created_at desc);

-- Redeeming points creates a personal, single-use voucher worth discount_cents.
-- active → reserved (attached to an unpaid order) → used (order paid). Cancelling an unused voucher returns the points.
create table if not exists public.loyalty_redemptions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete cascade,
  reward_id uuid references public.loyalty_rewards (id) on delete set null,
  reward_name text not null,
  points integer not null check (points > 0),
  discount_cents integer not null check (discount_cents > 0),
  status text not null default 'active' check (status in ('active', 'reserved', 'used', 'cancelled')),
  order_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists loyalty_redemptions_customer_idx on public.loyalty_redemptions (customer_id, status);

-- Server-side carts. The browser holds only a random token (sent as x-cart-token); the database stores its hash.
create table if not exists public.shopping_carts (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  customer_id uuid references public.customers (id) on delete set null,
  email text,
  discount_code text,
  redemption_id uuid references public.loyalty_redemptions (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  abandoned_email_at timestamptz,
  converted_order_id uuid
);
create index if not exists shopping_carts_customer_idx on public.shopping_carts (customer_id) where converted_order_id is null;

create table if not exists public.cart_items (
  cart_id uuid not null references public.shopping_carts (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  qty integer not null check (qty > 0 and qty <= 99),
  added_at timestamptz not null default now(),
  primary key (cart_id, product_id)
);

-- ═════════════════════════════ 5. DELIVERY, ORDERS, PAYMENTS ═════════════════════════════
-- Concentric rings around the shop (delivery_settings.origin). The first ring that contains the address wins.
create table if not exists public.delivery_zones (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  max_distance_m integer not null check (max_distance_m > 0),
  fee_cents integer not null default 0 check (fee_cents >= 0),
  min_order_cents integer not null default 0 check (min_order_cents >= 0),
  eta_minutes integer not null default 30 check (eta_minutes > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Optional overrides on PC4 level: 'allow' forces in-area, 'deny' forces out-of-area.
create table if not exists public.postcode_rules (
  pc4 text primary key check (pc4 ~ '^[1-9][0-9]{3}$'),
  rule text not null check (rule in ('allow', 'deny')),
  note text not null default '',
  created_at timestamptz not null default now()
);

-- Single row (id = 1).
create table if not exists public.delivery_settings (
  id integer primary key default 1 check (id = 1),
  origin_lat numeric(9, 6) not null default 52.367600 check (origin_lat between 50.5 and 53.8),
  origin_lng numeric(9, 6) not null default 4.904100 check (origin_lng between 3.2 and 7.3),
  free_delivery_from_cents integer not null default 3500 check (free_delivery_from_cents >= 0),
  out_of_area_message text not null default 'We bezorgen nog niet op dit adres. We breiden ons gebied regelmatig uit!',
  updated_at timestamptz not null default now()
);

create sequence if not exists public.order_number_seq start 1001;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  customer_id uuid not null references public.customers (id),
  cart_id uuid references public.shopping_carts (id) on delete set null,
  status text not null default 'awaiting_payment' check (status in
    ('awaiting_payment', 'new', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'cancelled', 'payment_failed')),
  payment_status text not null default 'open' check (payment_status in
    ('open', 'paid', 'failed', 'expired', 'canceled', 'refunded', 'partially_refunded')),
  payment_method text not null,
  access_token_hash text not null,          -- guest tracking link token (sha-256); never returned to browsers
  idempotency_key text unique,              -- prevents double orders from double clicks / retries
  contact_name text not null,
  contact_email text not null,
  contact_phone text not null,
  postcode text not null,
  house_number text not null,
  addition text not null default '',
  street text not null,
  city text not null,
  lat double precision,
  lng double precision,
  distance_m integer,
  zone_id uuid references public.delivery_zones (id) on delete set null,
  instructions text not null default '',
  items_total_cents integer not null check (items_total_cents >= 0),
  deposit_total_cents integer not null default 0 check (deposit_total_cents >= 0),
  discount_code_id uuid references public.discount_codes (id) on delete set null,
  code_discount_cents integer not null default 0 check (code_discount_cents >= 0),
  redemption_id uuid references public.loyalty_redemptions (id) on delete set null,
  reward_discount_cents integer not null default 0 check (reward_discount_cents >= 0),
  points_redeemed integer not null default 0,
  delivery_fee_cents integer not null default 0 check (delivery_fee_cents >= 0),
  total_cents integer not null check (total_cents >= 0),
  points_to_earn integer not null default 0 check (points_to_earn >= 0),
  points_awarded_at timestamptz,
  contains_age_restricted boolean not null default false,
  declared_birth_date date,
  id_check_status text not null default 'niet_nodig' check (id_check_status in ('niet_nodig', 'vereist', 'gecontroleerd', 'geweigerd')),
  id_checked_by uuid references auth.users (id) on delete set null,
  id_checked_at timestamptz,
  estimated_delivery_at timestamptz,
  cancel_reason text,
  marketing_opt_in boolean not null default false,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists orders_customer_idx on public.orders (customer_id, created_at desc);
create index if not exists orders_status_idx on public.orders (status, created_at desc);
create index if not exists orders_created_idx on public.orders (created_at desc);

-- Order lines keep name and prices AT THE TIME OF PURCHASE (product changes never alter old orders).
create table if not exists public.order_items (
  id bigserial primary key,
  order_id uuid not null references public.orders (id) on delete cascade,
  product_id uuid references public.products (id) on delete set null,
  name text not null,
  unit_label text not null default '',
  unit_price_cents integer not null check (unit_price_cents >= 0),
  original_price_cents integer not null check (original_price_cents >= 0),
  deposit_cents integer not null default 0 check (deposit_cents >= 0),
  qty integer not null check (qty > 0),
  points_each integer not null default 0,
  line_total_cents integer not null check (line_total_cents >= 0),
  age_restricted boolean not null default false
);
create index if not exists order_items_order_idx on public.order_items (order_id);
create index if not exists order_items_product_idx on public.order_items (product_id);

create table if not exists public.order_status_history (
  id bigserial primary key,
  order_id uuid not null references public.orders (id) on delete cascade,
  status text not null,
  note text not null default '',
  user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists order_status_history_idx on public.order_status_history (order_id, created_at);

create table if not exists public.order_notes (              -- internal staff notes, never shown to customers
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  author_id uuid references auth.users (id) on delete set null,
  body text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  provider text not null check (provider in ('mollie', 'test')),
  provider_payment_id text not null unique,
  status text not null,
  method text,
  amount_cents integer not null check (amount_cents >= 0),
  refunded_cents integer not null default 0 check (refunded_cents >= 0),
  checkout_url text,
  raw jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (refunded_cents <= amount_cents)
);
create index if not exists payments_order_idx on public.payments (order_id, created_at desc);

-- Every webhook call is logged. Processing itself is idempotent (row lock + state machine on the payment).
create table if not exists public.payment_webhook_events (
  id bigserial primary key,
  provider text not null,
  provider_payment_id text not null,
  status_seen text,
  outcome text not null,
  received_at timestamptz not null default now()
);
create index if not exists payment_webhook_events_idx on public.payment_webhook_events (provider_payment_id, received_at desc);

create table if not exists public.discount_redemptions (
  id bigserial primary key,
  code_id uuid not null references public.discount_codes (id) on delete cascade,
  order_id uuid not null unique references public.orders (id) on delete cascade,
  customer_id uuid not null references public.customers (id),
  released boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists discount_redemptions_code_idx on public.discount_redemptions (code_id) where not released;

-- ═════════════════════════════ 6. CONTENT, SETTINGS, E-MAIL, SUPPORT, AUDIT ═════════════════════════════
-- Key/value sections (store, hours, loyalty, crm, homepage, legal). Delivery lives in delivery_settings,
-- automations in email_automations. Defaults are inserted in section 11.
create table if not exists public.business_settings (
  key text primary key check (key in ('store', 'hours', 'loyalty', 'crm', 'homepage', 'legal')),
  value jsonb not null,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  author text not null,
  city text not null default '',
  rating integer not null check (rating between 1 and 5),
  body text not null,
  order_id uuid unique references public.orders (id) on delete set null,
  customer_id uuid references public.customers (id) on delete set null,
  approved boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.faqs (
  id uuid primary key default gen_random_uuid(),
  question text not null,
  answer text not null,
  sort integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.email_templates (
  key text primary key,
  name text not null,
  description text not null default '',
  subject text not null,
  body text not null,               -- light markup: **bold**, [[Button|url]], {{variable}}
  enabled boolean not null default true,
  is_marketing boolean not null default false,
  config jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.email_automations (
  key text primary key check (key in ('abandoned_cart', 'reactivation', 'birthday')),
  enabled boolean not null default true,
  delay_hours integer check (delay_hours is null or delay_hours between 1 and 72),
  config jsonb not null default '{}',
  last_run_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Outbox + log. Rows are inserted with template_key + vars; the email worker renders and sends them via
-- Resend. Marketing e-mails without consent are stored with status 'skipped' and never sent.
create table if not exists public.email_logs (
  id uuid primary key default gen_random_uuid(),
  template_key text,
  to_email text not null,
  customer_id uuid references public.customers (id) on delete set null,
  order_id uuid references public.orders (id) on delete set null,
  vars jsonb not null default '{}',
  raw_vars jsonb not null default '{}',
  subject text,
  html text,
  text_body text,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped', 'logged')),
  provider_message_id text,
  error text,
  attempts integer not null default 0,
  dedupe_key text unique,
  send_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists email_logs_queue_idx on public.email_logs (status, send_after);
create index if not exists email_logs_customer_idx on public.email_logs (customer_id, created_at desc);

create sequence if not exists public.ticket_number_seq start 501;
create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  number integer not null default nextval('public.ticket_number_seq') unique,
  customer_id uuid references public.customers (id) on delete set null,
  order_id uuid references public.orders (id) on delete set null,
  name text not null,
  email text not null,
  phone text not null default '',
  category text not null default 'algemeen' check (category in ('bestelling', 'bezorging', 'betaling', 'spaarpunten', 'account', 'algemeen')),
  subject text not null,
  status text not null default 'open' check (status in ('open', 'in_behandeling', 'gesloten')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists support_tickets_customer_idx on public.support_tickets (customer_id);
create index if not exists support_tickets_status_idx on public.support_tickets (status, updated_at desc);

create table if not exists public.support_messages (
  id bigserial primary key,
  ticket_id uuid not null references public.support_tickets (id) on delete cascade,
  from_staff boolean not null default false,
  user_id uuid references auth.users (id) on delete set null,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists support_messages_idx on public.support_messages (ticket_id, created_at);

create table if not exists public.audit_logs (
  id bigserial primary key,
  user_id uuid references auth.users (id) on delete set null,
  action text not null,
  entity text not null,
  entity_id text,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_idx on public.audit_logs (created_at desc);

-- Sliding-window rate limits used by Edge Functions (contact form, checkout, delivery checks…).
create table if not exists public.rate_limits (
  key text not null,
  created_at timestamptz not null default now()
);
create index if not exists rate_limits_idx on public.rate_limits (key, created_at);

-- CRM aggregates over qualifying (paid, not cancelled) orders.
create or replace view public.customer_stats with (security_invoker = true) as
select c.id as customer_id,
       count(o.id) filter (where o.payment_status in ('paid', 'partially_refunded') and o.status <> 'cancelled')::int as order_count,
       coalesce(sum(o.total_cents) filter (where o.payment_status in ('paid', 'partially_refunded') and o.status <> 'cancelled'), 0)::bigint as total_spent_cents,
       max(o.created_at) filter (where o.payment_status in ('paid', 'partially_refunded')) as last_order_at,
       min(o.created_at) filter (where o.payment_status in ('paid', 'partially_refunded')) as first_order_at
from public.customers c
left join public.orders o on o.customer_id = c.id
group by c.id;

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['profiles','admin_users','customers','addresses','product_categories','products','product_images',
    'discount_codes','promotions','loyalty_rewards','loyalty_redemptions','shopping_carts','delivery_zones','delivery_settings',
    'orders','payments','business_settings','email_templates','email_automations','support_tickets','loyalty_accounts']
  loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- ═════════════════════════════ 7. INTERNAL FUNCTIONS & TRIGGERS ═════════════════════════════
-- Role checks. SECURITY DEFINER so policies can call them without recursion; they read only admin_users.
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admin_users a where a.user_id = auth.uid() and a.active);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admin_users a where a.user_id = auth.uid() and a.active and a.role = 'admin');
$$;

-- True when products in this category may be shown to visitors (no category, or active and not tobacco).
create or replace function public.category_is_public(p_category uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_category is null or exists (select 1 from public.product_categories c
                                        where c.id = p_category and c.active and coalesce(c.restriction, '') <> 'tobacco');
$$;

-- The CRM customer id of the signed-in user (null for visitors).
create or replace function public.my_customer_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select c.id from public.customers c where c.user_id = auth.uid() and auth.uid() is not null;
$$;

create or replace function public.log_customer_event(p_customer uuid, p_type text, p_summary text, p_data jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into public.customer_events (customer_id, type, summary, data) values (p_customer, p_type, p_summary, coalesce(p_data, '{}'));
$$;

-- Loyalty ledger: applies a movement exactly once (idempotency key) under a row lock.
-- Returns false when the key was already applied. Raises 'insufficient_points' when the balance would go negative.
create or replace function public.apply_points(
  p_customer uuid, p_type text, p_points integer, p_description text, p_key text,
  p_order uuid default null, p_redemption uuid default null, p_created_by uuid default null, p_allow_negative boolean default false)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_balance integer;
begin
  if p_points = 0 then return false; end if;
  insert into public.loyalty_accounts (customer_id) values (p_customer) on conflict (customer_id) do nothing;
  select balance into v_balance from public.loyalty_accounts where customer_id = p_customer for update;
  if exists (select 1 from public.loyalty_transactions where idempotency_key = p_key) then
    return false;
  end if;
  if v_balance + p_points < 0 and not p_allow_negative then
    raise exception 'Onvoldoende spaarpunten.' using errcode = 'P0001', hint = 'insufficient_points';
  end if;
  update public.loyalty_accounts
     set balance = v_balance + p_points,
         lifetime_earned = lifetime_earned + case when p_type in ('earn', 'welcome') and p_points > 0 then p_points else 0 end
   where customer_id = p_customer;
  insert into public.loyalty_transactions (customer_id, order_id, redemption_id, type, points, balance_after, description, idempotency_key, created_by)
  values (p_customer, p_order, p_redemption, p_type, p_points, v_balance + p_points, p_description, p_key, p_created_by);
  perform public.log_customer_event(p_customer, 'punten',
    (case when p_points > 0 then '+' else '' end) || p_points || ' punten — ' || p_description,
    jsonb_build_object('orderId', p_order, 'type', p_type));
  return true;
end $$;

-- Reverses an earlier movement (no-op when it never happened or was already reversed).
create or replace function public.reverse_points(p_original_key text, p_type text, p_description text, p_created_by uuid default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  select customer_id, order_id, redemption_id, points into r from public.loyalty_transactions where idempotency_key = p_original_key;
  if not found then return false; end if;
  return public.apply_points(r.customer_id, p_type, -r.points, p_description, p_original_key || ':reversed',
                             r.order_id, r.redemption_id, p_created_by, p_type = 'earn_reversal');
end $$;

-- Awards the points of a paid order once. Only registered customers earn points.
create or replace function public.award_order_points(p_order uuid, p_actor uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_ord record; v_enabled boolean;
begin
  select ord.*, (cus.user_id is not null) as registered into v_ord
    from public.orders ord join public.customers cus on cus.id = ord.customer_id where ord.id = p_order for update of ord;
  if not found then return 0; end if;
  select coalesce((value ->> 'enabled')::boolean, true) into v_enabled from public.business_settings where key = 'loyalty';
  if not coalesce(v_enabled, true) or not v_ord.registered or v_ord.points_to_earn <= 0 then return 0; end if;
  if v_ord.payment_status not in ('paid', 'partially_refunded') or v_ord.status in ('cancelled', 'payment_failed', 'awaiting_payment') then return 0; end if;
  if public.apply_points(v_ord.customer_id, 'earn', v_ord.points_to_earn, 'Gespaard met bestelling ' || v_ord.number, 'earn:' || v_ord.id, v_ord.id, null, p_actor) then
    update public.orders set points_awarded_at = now() where id = v_ord.id;
    return v_ord.points_to_earn;
  end if;
  return 0;
end $$;

-- Stock changes → inventory_movements. Callers describe the change with transaction-local settings:
--   select set_config('nachtdraken.stock_reason', 'order', true), set_config('nachtdraken.stock_order', '<uuid>', true);
create or replace function public.track_stock_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_reason text; v_order text; v_actor text;
begin
  if new.stock is not distinct from old.stock then return new; end if;
  v_reason := coalesce(nullif(current_setting('nachtdraken.stock_reason', true), ''), 'admin');
  v_order := nullif(current_setting('nachtdraken.stock_order', true), '');
  v_actor := coalesce(nullif(current_setting('nachtdraken.actor', true), ''), auth.uid()::text);
  insert into public.inventory_movements (product_id, change, stock_after, reason, order_id, created_by)
  values (new.id, coalesce(new.stock, 0) - coalesce(old.stock, 0), new.stock, v_reason, v_order::uuid, v_actor::uuid);
  return new;
end $$;
drop trigger if exists track_stock_change on public.products;
create trigger track_stock_change after update of stock on public.products for each row execute function public.track_stock_change();

-- Price changes → price_history (needed for the 30-day lowest price rule).
create or replace function public.track_price_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.price_cents is distinct from old.price_cents then
    insert into public.price_history (product_id, price_cents, created_by)
    values (new.id, new.price_cents, coalesce(nullif(current_setting('nachtdraken.actor', true), '')::uuid, auth.uid()));
  end if;
  return new;
end $$;
drop trigger if exists track_price_change on public.products;
create trigger track_price_change after insert or update of price_cents on public.products for each row execute function public.track_price_change();

-- Alcohol categories are always 18+.
create or replace function public.enforce_age_restriction() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.category_id is not null and exists (select 1 from public.product_categories c where c.id = new.category_id and c.restriction = 'alcohol') then
    new.age_restricted := true;
  end if;
  return new;
end $$;
drop trigger if exists enforce_age_restriction on public.products;
create trigger enforce_age_restriction before insert or update of category_id, age_restricted on public.products
  for each row execute function public.enforce_age_restriction();

-- Keep products.image_url equal to the primary image (fast catalogue queries).
create or replace function public.sync_primary_image() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_product uuid;
begin
  v_product := coalesce(new.product_id, old.product_id);
  update public.products p
     set image_url = (select i.url from public.product_images i where i.product_id = v_product order by i.is_primary desc, i.sort, i.created_at limit 1)
   where p.id = v_product;
  return null;
end $$;
drop trigger if exists sync_primary_image on public.product_images;
create trigger sync_primary_image after insert or update or delete on public.product_images for each row execute function public.sync_primary_image();

-- New Supabase Auth user → profile, CRM customer, loyalty account, welcome points, welcome e-mail.
-- Sign-up metadata (options.data in supabase.auth.signUp): name, phone, birth_date, marketing (boolean).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := left(coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name', ''), 120);
  v_phone text := left(coalesce(new.raw_user_meta_data ->> 'phone', ''), 30);
  v_birth date;
  v_marketing boolean := coalesce((new.raw_user_meta_data ->> 'marketing')::boolean, false);
  v_staff boolean := coalesce((new.raw_app_meta_data ->> 'staff')::boolean, false);
  v_customer uuid;
  v_welcome integer;
  v_loyalty jsonb;
begin
  begin
    v_birth := nullif(new.raw_user_meta_data ->> 'birth_date', '')::date;
  exception when others then v_birth := null;
  end;
  insert into public.profiles (id, full_name) values (new.id, v_name) on conflict (id) do nothing;
  if v_staff or coalesce(new.is_anonymous, false) then return new; end if;   -- staff accounts created by an admin are not shoppers

  insert into public.customers (user_id, email, name, phone, birth_date, is_guest, email_verified,
                                marketing_consent, marketing_consent_at, marketing_consent_source)
  values (new.id, lower(new.email), v_name, v_phone, v_birth, false, new.email_confirmed_at is not null,
          v_marketing, case when v_marketing then now() end, case when v_marketing then 'registratie' end)
  on conflict (user_id) do nothing
  returning id into v_customer;
  if v_customer is null then return new; end if;

  insert into public.loyalty_accounts (customer_id) values (v_customer) on conflict do nothing;
  perform public.log_customer_event(v_customer, 'klant', 'Account aangemaakt');
  if v_marketing then perform public.log_customer_event(v_customer, 'toestemming', 'Aangemeld voor nieuws en aanbiedingen (registratie)'); end if;

  select value into v_loyalty from public.business_settings where key = 'loyalty';
  v_welcome := coalesce((v_loyalty ->> 'welcomePoints')::int, 0);
  if coalesce((v_loyalty ->> 'enabled')::boolean, true) and v_welcome > 0 then
    perform public.apply_points(v_customer, 'welcome', v_welcome, 'Welkomstpunten', 'welcome:' || v_customer);
  end if;

  insert into public.email_logs (template_key, to_email, customer_id, vars, dedupe_key)
  values ('welcome', lower(new.email), v_customer,
          jsonb_build_object('naam', coalesce(nullif(split_part(v_name, ' ', 1), ''), 'daar'), 'punten', v_welcome, 'winkel_url', '{{site_url}}/winkel'),
          'welcome:' || v_customer)
  on conflict (dedupe_key) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- E-mail confirmed (or changed) → mark verified and attach guest orders placed with the same, now proven, address.
-- Guest data is never merged on sign-up alone: only after Supabase Auth confirmed the address.
create or replace function public.handle_user_email_confirmed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_customer uuid; g record; v_moved integer;
begin
  select id into v_customer from public.customers where user_id = new.id;
  if v_customer is null then return new; end if;
  if new.email is distinct from old.email then
    update public.customers set email = lower(new.email), email_verified = new.email_confirmed_at is not null where id = v_customer;
  end if;
  if new.email_confirmed_at is not null and (old.email_confirmed_at is null or new.email is distinct from old.email) then
    update public.customers set email_verified = true where id = v_customer;
    perform public.log_customer_event(v_customer, 'klant', 'E-mailadres geverifieerd');
    for g in select id from public.customers
              where user_id is null and merged_into is null and lower(email) = lower(new.email) for update loop
      update public.orders set customer_id = v_customer where customer_id = g.id;
      get diagnostics v_moved = row_count;
      update public.support_tickets set customer_id = v_customer where customer_id = g.id;
      update public.discount_redemptions set customer_id = v_customer where customer_id = g.id;
      update public.customer_notes set customer_id = v_customer where customer_id = g.id;
      update public.customers set merged_into = v_customer where id = g.id;
      perform public.log_customer_event(v_customer, 'klant', 'Gastbestellingen gekoppeld na e-mailverificatie (' || v_moved || ' bestellingen)',
                                        jsonb_build_object('guestId', g.id));
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_email_confirmed on auth.users;
create trigger on_auth_user_email_confirmed after update of email_confirmed_at, email on auth.users
  for each row execute function public.handle_user_email_confirmed();

-- Order numbers: ND<yy><mm>-<sequence>, e.g. ND2612-1042.
create or replace function public.next_order_number() returns text
language sql security definer set search_path = '' as $$
  select 'ND' || to_char(now() at time zone 'Europe/Amsterdam', 'YYMM') || '-' || nextval('public.order_number_seq');
$$;

-- ═════════════════════════════ 8. READ API FOR THE WEBSITE (RPC) ═════════════════════════════
-- Public settings section with defaults.
create or replace function public.setting(p_key text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select value from public.business_settings where key = p_key), '{}'::jsonb);
$$;

create or replace function public.promo_active(p public.products) returns boolean
language sql stable set search_path = '' as $$
  select p.promo_price_cents is not null and p.promo_price_cents < p.price_cents
     and (p.promo_starts_at is null or p.promo_starts_at <= now())
     and (p.promo_ends_at is null or p.promo_ends_at > now());
$$;

create or replace function public.effective_price(p public.products) returns integer
language sql stable set search_path = '' as $$
  select case when public.promo_active(p) then p.promo_price_cents else p.price_cents end;
$$;

-- The product shape the website uses (camelCase, same as the frontend's Product type).
create or replace function public.product_json(p public.products, c public.product_categories, p_alcohol boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_promo boolean := public.promo_active(p); v_reason text; img record;
begin
  if not p.available or c.active is false then v_reason := 'Niet beschikbaar';
  elsif c.restriction = 'tobacco' then v_reason := 'Niet online verkrijgbaar';
  elsif p.age_restricted and not p_alcohol then v_reason := 'Binnenkort online';
  elsif p.stock is not null and p.stock <= 0 then v_reason := 'Uitverkocht';
  end if;
  select i.credit, i.source_url, i.license into img from public.product_images i
   where i.product_id = p.id order by i.is_primary desc, i.sort limit 1;
  return jsonb_build_object(
    'id', p.id, 'slug', p.slug, 'name', p.name, 'description', p.description,
    'categoryId', p.category_id, 'categorySlug', c.slug, 'categoryName', c.name,
    'priceCents', p.price_cents, 'effectivePriceCents', case when v_promo then p.promo_price_cents else p.price_cents end,
    'promo', v_promo, 'promoEndsAt', case when v_promo then p.promo_ends_at end,
    'discountPercent', case when v_promo and p.price_cents > 0 then round((1 - p.promo_price_cents::numeric / p.price_cents) * 100)::int else 0 end,
    'depositCents', p.deposit_cents, 'unitLabel', p.unit_label, 'unitPriceLabel', p.unit_price_label, 'points', p.points,
    'imageUrl', p.image_url, 'imageCredit', nullif(img.credit, ''), 'imageSourceUrl', nullif(img.source_url, ''), 'imageLicense', nullif(img.license, ''),
    'available', v_reason is null, 'unavailableReason', v_reason,
    'lowStock', case when p.stock is not null and p.stock > 0 and p.stock <= 5 then p.stock end,
    'maxQty', case when p.stock is not null then least(99, greatest(0, p.stock)) else 99 end,
    'ageRestricted', p.age_restricted, 'isBundle', p.is_bundle, 'isNew', p.is_new, 'featured', p.featured, 'tags', to_jsonb(p.tags));
end $$;

-- Opening state in Europe/Amsterdam. Handles opening windows that run past midnight.
create or replace function public.opening_state(p_hours jsonb default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  h jsonb := coalesce(p_hours, public.setting('hours'));
  local timestamp := now() at time zone 'Europe/Amsterdam';
  wd int := extract(dow from local)::int;
  mins int := extract(hour from local)::int * 60 + extract(minute from local)::int;
  cutoff int := coalesce((h ->> 'lastOrderMinutesBeforeClose')::int, 0);
  d jsonb; o int; cl int; i int; closes text := null;
begin
  for i in 0..1 loop        -- today, then the window that started yesterday
    select x into d from jsonb_array_elements(h -> 'days') x where (x ->> 'day')::int = ((wd - i + 7) % 7);
    if d is not null and not coalesce((d ->> 'closed')::boolean, false) then
      o := split_part(d ->> 'open', ':', 1)::int * 60 + split_part(d ->> 'open', ':', 2)::int;
      cl := split_part(d ->> 'close', ':', 1)::int * 60 + split_part(d ->> 'close', ':', 2)::int;
      if cl <= o then cl := cl + 1440; end if;
      if mins + i * 1440 >= o and mins + i * 1440 < cl - cutoff then closes := d ->> 'close'; exit; end if;
    end if;
  end loop;
  if closes is not null then
    return jsonb_build_object('open', true, 'closesAt', closes, 'nextOpen', null);
  end if;
  for i in 0..7 loop
    select x into d from jsonb_array_elements(h -> 'days') x where (x ->> 'day')::int = ((wd + i) % 7);
    if d is not null and not coalesce((d ->> 'closed')::boolean, false) then
      o := split_part(d ->> 'open', ':', 1)::int * 60 + split_part(d ->> 'open', ':', 2)::int;
      if i > 0 or o > mins then
        return jsonb_build_object('open', false, 'closesAt', null, 'nextOpen', jsonb_build_object('day', (wd + i) % 7, 'time', d ->> 'open'));
      end if;
    end if;
  end loop;
  return jsonb_build_object('open', false, 'closesAt', null, 'nextOpen', null);
end $$;

-- Shop configuration for every page (store details, hours, delivery, loyalty, categories).
create or replace function public.get_public_config() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'store', public.setting('store'),
    'hours', public.setting('hours'),
    'opening', public.opening_state(),
    'delivery', jsonb_build_object(
      'freeDeliveryFromCents', (select free_delivery_from_cents from public.delivery_settings where id = 1),
      'zones', coalesce((select jsonb_agg(jsonb_build_object('name', z.name, 'max_distance_m', z.max_distance_m, 'fee_cents', z.fee_cents,
                                 'min_order_cents', z.min_order_cents, 'eta_minutes', z.eta_minutes) order by z.max_distance_m)
                          from public.delivery_zones z where z.active), '[]')),
    'loyalty', jsonb_build_object(
      'enabled', coalesce((public.setting('loyalty') ->> 'enabled')::boolean, true),
      'welcomePoints', coalesce((public.setting('loyalty') ->> 'welcomePoints')::int, 0),
      'awardOn', coalesce(public.setting('loyalty') ->> 'awardOn', 'paid'),
      'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'points_cost', r.points_cost, 'discount_cents', r.discount_cents) order by r.points_cost)
                           from public.loyalty_rewards r where r.active), '[]')),
    'homepage', jsonb_build_object('heroTitle', public.setting('homepage') ->> 'heroTitle', 'heroSubtitle', public.setting('homepage') ->> 'heroSubtitle',
                                   'announcement', coalesce(public.setting('homepage') ->> 'announcement', '')),
    'alcoholSalesEnabled', coalesce((public.setting('legal') ->> 'alcoholSalesEnabled')::boolean, false),
    'payments', jsonb_build_object('methods', jsonb_build_array('ideal', 'creditcard', 'applepay', 'bancontact')),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name, 'color', c.color, 'restriction', c.restriction,
        'image_url', coalesce(c.image_url, (select p.image_url from public.products p where p.category_id = c.id and p.deleted_at is null and p.available
                                              and coalesce(p.image_url, '') <> '' order by p.featured desc, p.sort, p.name limit 1))) order by c.sort, c.name)
        from public.product_categories c where c.active and coalesce(c.restriction, '') <> 'tobacco'), '[]'));
$$;

-- Product listing with filters and sorting (shop, category pages, deals, search results).
create or replace function public.list_products(
  p_category text default null, p_q text default null, p_deals boolean default false, p_instock boolean default false,
  p_points boolean default false, p_bundles boolean default false, p_new boolean default false, p_no_age boolean default false,
  p_min integer default null, p_max integer default null, p_sort text default 'populair', p_limit integer default 60, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_alcohol boolean := coalesce((public.setting('legal') ->> 'alcoholSalesEnabled')::boolean, false);
  v_like text := case when nullif(trim(p_q), '') is null then null
                      else '%' || replace(replace(replace(trim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%' end;
  v_limit int := least(greatest(coalesce(p_limit, 60), 1), 200);
  v_rows jsonb;
begin
  with base as (
    select p, c, public.effective_price(p) as eff,
           coalesce((select sum(oi.qty) from public.order_items oi where oi.product_id = p.id), 0) as pop
      from public.products p left join public.product_categories c on c.id = p.category_id
     where p.deleted_at is null and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
       and (p_category is null or c.slug = p_category)
       and (v_like is null or p.name ilike v_like or p.description ilike v_like or array_to_string(p.tags, ' ') ilike v_like)
       and (not p_deals or public.promo_active(p))
       and (not p_instock or (p.available and (p.stock is null or p.stock > 0)))
       and (not p_points or p.points > 0)
       and (not p_bundles or p.is_bundle)
       and (not p_new or p.is_new)
       and (not p_no_age or not p.age_restricted)
  ), filtered as (
    select * from base where (p_min is null or eff >= p_min) and (p_max is null or eff <= p_max)
     order by
       case when p_sort = 'prijs_op' then eff end asc,
       case when p_sort = 'prijs_af' then eff end desc,
       case when p_sort = 'naam' then (p).name end asc,
       case when p_sort = 'nieuw' then (p).created_at end desc,
       case when p_sort = 'korting' then ((p).price_cents - eff)::numeric / greatest((p).price_cents, 1) end desc,
       case when coalesce(p_sort, 'populair') not in ('prijs_op', 'prijs_af', 'naam', 'nieuw', 'korting') then pop end desc,
       (p).sort, (p).name
     limit v_limit + 1 offset greatest(coalesce(p_offset, 0), 0)
  )
  select coalesce(jsonb_agg(public.product_json(p, c, v_alcohol)), '[]') into v_rows from filtered;
  return jsonb_build_object('products', (select coalesce(jsonb_agg(x), '[]') from (select x from jsonb_array_elements(v_rows) with ordinality t(x, n) where n <= v_limit order by n) s),
                            'hasMore', jsonb_array_length(v_rows) > v_limit);
end $$;

create or replace function public.get_product(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_alcohol boolean := coalesce((public.setting('legal') ->> 'alcoholSalesEnabled')::boolean, false);
  p public.products; c public.product_categories;
begin
  select pr.* into p from public.products pr left join public.product_categories ca on ca.id = pr.category_id
   where pr.slug = p_slug and pr.deleted_at is null and coalesce(ca.active, true) and coalesce(ca.restriction, '') <> 'tobacco';
  if not found then return null; end if;
  select * into c from public.product_categories where id = p.category_id;
  return jsonb_build_object(
    'product', public.product_json(p, c, v_alcohol),
    'related', coalesce((select jsonb_agg(public.product_json(r, c, v_alcohol)) from (
        select r.* from public.products r where r.category_id = p.category_id and r.id <> p.id and r.deleted_at is null and r.available
         order by r.featured desc, random() limit 8) r), '[]'),
    'bundleItems', coalesce((select jsonb_agg(jsonb_build_object('name', pr.name, 'slug', pr.slug, 'qty', b.qty))
                               from public.bundle_items b join public.products pr on pr.id = b.product_id where b.bundle_id = p.id), '[]'));
end $$;

create or replace function public.search_suggest(p_q text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_alcohol boolean := coalesce((public.setting('legal') ->> 'alcoholSalesEnabled')::boolean, false);
  v_term text := trim(coalesce(p_q, ''));
  v_esc text := replace(replace(replace(trim(coalesce(p_q, '')), '\', '\\'), '%', '\%'), '_', '\_');
begin
  if length(v_term) < 1 then
    return jsonb_build_object('popular', true, 'categories', '[]'::jsonb, 'products', coalesce((
      select jsonb_agg(public.product_json(p, c, v_alcohol) order by p.sort) from (
        select p.*, c.id as cid from public.products p left join public.product_categories c on c.id = p.category_id
         where p.deleted_at is null and p.featured and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco' order by p.sort limit 6) x
        join public.products p on p.id = x.id left join public.product_categories c on c.id = x.cid), '[]'));
  end if;
  return jsonb_build_object('popular', false,
    'products', coalesce((select jsonb_agg(j order by rank_prefix desc, avail desc, nm) from (
        select public.product_json(p, c, v_alcohol) j, (p.name ilike v_esc || '%') rank_prefix, p.available avail, p.name nm
          from public.products p left join public.product_categories c on c.id = p.category_id
         where p.deleted_at is null and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
           and (p.name ilike '%' || v_esc || '%' or array_to_string(p.tags, ' ') ilike '%' || v_esc || '%')
         order by (p.name ilike v_esc || '%') desc, p.available desc, p.name limit 8) s), '[]'),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('slug', slug, 'name', name)) from (
        select slug, name from public.product_categories where active and coalesce(restriction, '') <> 'tobacco'
           and name ilike '%' || v_esc || '%' limit 3) s), '[]'));
end $$;

-- Homepage blocks. "again" (reorder suggestions) only for the signed-in customer.
create or replace function public.get_home() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_alcohol boolean := coalesce((public.setting('legal') ->> 'alcoholSalesEnabled')::boolean, false);
  hp jsonb := public.setting('homepage');
  v_featured uuid[];
  v_me uuid := public.my_customer_id();
begin
  select array_agg(x::uuid) into v_featured from jsonb_array_elements_text(coalesce(hp -> 'featuredProductIds', '[]')) x
   where x ~ '^[0-9a-f-]{36}$';
  return jsonb_build_object(
    'banners', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'subtitle', b.subtitle, 'cta_label', b.cta_label,
                          'cta_href', b.cta_href, 'image_url', b.image_url, 'theme', b.theme) order by b.sort)
                         from public.promotions b where b.active and (b.starts_at is null or b.starts_at <= now()) and (b.ends_at is null or b.ends_at > now())), '[]'),
    'deals', case when coalesce((hp ->> 'showDeals')::boolean, true) then coalesce((select jsonb_agg(public.product_json(p, c, v_alcohol) order by p.sort, p.name)
              from (select p.* from public.products p where p.deleted_at is null and p.available and public.promo_active(p) order by p.sort, p.name limit 12) p
              left join public.product_categories c on c.id = p.category_id where coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'), '[]') else '[]' end,
    'bestsellers', coalesce((select jsonb_agg(public.product_json(p, c, v_alcohol) order by s.n desc nulls last, p.featured desc, p.sort) from (
              select p.id, coalesce((select sum(oi.qty) from public.order_items oi join public.orders o on o.id = oi.order_id
                       where oi.product_id = p.id and o.payment_status = 'paid' and o.created_at > now() - interval '30 days'), 0) n
                from public.products p left join public.product_categories c on c.id = p.category_id
               where p.deleted_at is null and p.available and not p.is_bundle and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
               order by 2 desc, p.featured desc, p.sort limit 12) s
              join public.products p on p.id = s.id left join public.product_categories c on c.id = p.category_id), '[]'),
    'featured', coalesce((select jsonb_agg(public.product_json(p, c, v_alcohol) order by coalesce(array_position(v_featured, p.id), 1000), p.sort)
              from public.products p left join public.product_categories c on c.id = p.category_id
             where p.deleted_at is null and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
               and case when coalesce(array_length(v_featured, 1), 0) > 0 then p.id = any (v_featured) else p.featured end), '[]'),
    'fresh', case when coalesce((hp ->> 'showNew')::boolean, true) then coalesce((select jsonb_agg(public.product_json(p, c, v_alcohol) order by p.created_at desc)
              from public.products p left join public.product_categories c on c.id = p.category_id
             where p.deleted_at is null and p.is_new and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'), '[]') else '[]' end,
    'bundles', case when coalesce((hp ->> 'showBundles')::boolean, true) then coalesce((select jsonb_agg(public.product_json(p, c, v_alcohol) order by p.sort)
              from public.products p left join public.product_categories c on c.id = p.category_id
             where p.deleted_at is null and p.is_bundle and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'), '[]') else '[]' end,
    'again', case when v_me is null then '[]'::jsonb else coalesce((select jsonb_agg(public.product_json(p, c, v_alcohol) order by m.n desc) from (
              select oi.product_id, sum(oi.qty) n from public.order_items oi join public.orders o on o.id = oi.order_id
               where o.customer_id = v_me and o.payment_status in ('paid', 'partially_refunded') and oi.product_id is not null group by oi.product_id order by 2 desc limit 12) m
              join public.products p on p.id = m.product_id left join public.product_categories c on c.id = p.category_id
             where p.deleted_at is null and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'), '[]') end,
    'reviews', case when coalesce((hp ->> 'showReviews')::boolean, true) then coalesce((select jsonb_agg(jsonb_build_object('author', author, 'city', city, 'rating', rating, 'body', body))
              from (select * from public.reviews where approved order by created_at desc limit 6) r), '[]') else '[]' end,
    'faqs', coalesce((select jsonb_agg(jsonb_build_object('question', question, 'answer', answer) order by sort) from public.faqs where active), '[]'),
    'rating', (select jsonb_build_object('avg', round(avg(rating)::numeric, 1), 'n', count(*)) from public.reviews where approved));
end $$;

create or replace function public.get_image_credits() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'slug', p.slug, 'imageUrl', i.url, 'credit', i.credit,
                  'sourceUrl', nullif(i.source_url, ''), 'license', nullif(i.license, '')) order by p.name), '[]')
    from public.products p join public.product_images i on i.product_id = p.id and i.is_primary
    left join public.product_categories c on c.id = p.category_id
   where p.deleted_at is null and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco' and i.credit <> '';
$$;

-- ── Signed-in customer (these run as the caller: RLS decides what they can see) ──
-- The signed-in user's own account summary (role comes from admin_users, never from the client).
create or replace function public.get_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else (
    select jsonb_build_object('id', u.id, 'email', u.email, 'name', coalesce(nullif(c.name, ''), pr.full_name, ''),
      'role', coalesce((select a.role from public.admin_users a where a.user_id = u.id and a.active), 'customer'),
      'emailVerified', u.email_confirmed_at is not null, 'phone', coalesce(c.phone, ''), 'birthDate', c.birth_date,
      'pointsBalance', coalesce(la.balance, 0), 'marketingConsent', coalesce(c.marketing_consent, false), 'theme', pr.theme)
      from auth.users u left join public.profiles pr on pr.id = u.id left join public.customers c on c.user_id = u.id
      left join public.loyalty_accounts la on la.customer_id = c.id
     where u.id = auth.uid()) end;
$$;

create or replace function public.my_orders() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('number', o.number, 'status', o.status, 'payment_status', o.payment_status,
           'total_cents', o.total_cents, 'created_at', o.created_at, 'points_to_earn', o.points_to_earn,
           'item_count', (select count(*) from public.order_items i where i.order_id = o.id)) order by o.created_at desc), '[]')
    from public.orders o where o.customer_id = public.my_customer_id();
$$;

create or replace function public.my_account_stats() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('orderCount', coalesce(st.order_count, 0), 'totalSpentCents', coalesce(st.total_spent_cents, 0))
    from (select 1) x left join public.customer_stats st on st.customer_id = public.my_customer_id();
$$;

create or replace function public.my_points() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'balance', coalesce((select balance from public.loyalty_accounts where customer_id = public.my_customer_id()), 0),
    'pending', coalesce((select sum(points_to_earn) from public.orders where customer_id = public.my_customer_id()
                          and points_awarded_at is null and payment_status = 'paid' and status in ('new', 'preparing', 'ready', 'out_for_delivery')), 0),
    'transactions', coalesce((select jsonb_agg(jsonb_build_object('type', t.type, 'points', t.points, 'description', t.description,
                       'created_at', t.created_at, 'order_number', o.number) order by t.created_at desc, t.id desc)
                       from public.loyalty_transactions t left join public.orders o on o.id = t.order_id
                      where t.customer_id = public.my_customer_id()), '[]'),
    'redemptions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.reward_name, 'points', r.points, 'discount_cents', r.discount_cents,
                       'status', r.status, 'created_at', r.created_at) order by r.created_at desc)
                       from public.loyalty_redemptions r where r.customer_id = public.my_customer_id() and r.status in ('active', 'reserved')), '[]'),
    'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'points_cost', points_cost, 'discount_cents', discount_cents) order by points_cost)
                       from public.loyalty_rewards where active), '[]'));
$$;

create or replace function public.my_addresses() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(a) - 'customer_id' order by a.is_default desc, a.created_at), '[]')
    from public.addresses a where a.customer_id = public.my_customer_id();
$$;

-- ═════════════════════════════ 9. ROW LEVEL SECURITY ═════════════════════════════
-- Principle: browsers never write business tables directly. All writes go through Edge Functions (which
-- validate, authorise and run in transactions) or Supabase Auth/Storage. Browsers may only READ, and only
-- what the policies below allow. Edge Functions connect as the database owner and bypass RLS by design.

-- 9a. Lock everything down, then grant precisely.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

-- Public catalogue & content (rows filtered by policies)
grant select on public.product_categories, public.products, public.product_images, public.bundle_items, public.promotions,
                public.loyalty_rewards, public.delivery_zones, public.faqs, public.reviews to anon, authenticated;
-- Own data / staff data (rows filtered by policies)
grant select on public.profiles, public.admin_users, public.customers, public.addresses, public.orders, public.order_items,
                public.order_status_history, public.loyalty_accounts, public.loyalty_transactions, public.loyalty_redemptions,
                public.support_tickets, public.support_messages, public.customer_stats to authenticated;
grant select on public.customer_notes, public.customer_events, public.order_notes, public.payments, public.discount_codes,
                public.discount_redemptions, public.postcode_rules, public.delivery_settings, public.business_settings,
                public.email_templates, public.email_automations, public.email_logs, public.price_history,
                public.inventory_movements, public.audit_logs, public.payment_webhook_events, public.shopping_carts, public.cart_items to authenticated;
-- The only direct write a browser may do: its own display name and theme.
grant update (full_name, theme) on public.profiles to authenticated;

-- Callable from the browser
grant execute on function public.get_public_config(), public.list_products(text, text, boolean, boolean, boolean, boolean, boolean, boolean, integer, integer, text, integer, integer),
  public.get_product(text), public.search_suggest(text), public.get_home(), public.get_image_credits(), public.opening_state(jsonb)
  to anon, authenticated;
grant execute on function public.get_me(), public.my_orders(), public.my_account_stats(), public.my_points(), public.my_addresses(),
  public.is_staff(), public.is_admin(), public.my_customer_id(), public.category_is_public(uuid) to authenticated;
grant execute on function public.get_me(), public.is_staff(), public.is_admin(), public.my_customer_id(), public.category_is_public(uuid) to anon;
-- Used inside policies/views/read functions
grant execute on function public.promo_active(public.products), public.effective_price(public.products) to anon, authenticated;
-- NOT granted (server-only): apply_points, reverse_points, award_order_points, next_order_number, log_customer_event,
-- setting, product_json, handle_new_user, handle_user_email_confirmed, track_* (functions run them as the owner).

-- 9b. Enable RLS on every table
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Helper to (re)create a policy
create or replace function pg_temp.policy(p_table text, p_name text, p_cmd text, p_roles text, p_using text, p_check text default null)
returns void language plpgsql as $$
begin
  execute format('drop policy if exists %I on public.%I', p_name, p_table);
  execute format('create policy %I on public.%I for %s to %s using (%s)%s', p_name, p_table, p_cmd, p_roles, p_using,
                 case when p_check is null then '' else format(' with check (%s)', p_check) end);
end $$;

-- Catalogue: visitors see visible products; staff see everything (including hidden/deleted) for the dashboard.
select pg_temp.policy('product_categories', 'public_read_active', 'select', 'anon, authenticated',
  'active and coalesce(restriction, '''') <> ''tobacco'' or (select public.is_staff())');
select pg_temp.policy('products', 'public_read_visible', 'select', 'anon, authenticated',
  'deleted_at is null and public.category_is_public(category_id) or (select public.is_staff())');
select pg_temp.policy('product_images', 'public_read_visible', 'select', 'anon, authenticated',
  'exists (select 1 from public.products p where p.id = product_id)');
select pg_temp.policy('bundle_items', 'public_read_visible', 'select', 'anon, authenticated',
  'exists (select 1 from public.products p where p.id = bundle_id)');
select pg_temp.policy('promotions', 'public_read_live', 'select', 'anon, authenticated',
  'active and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now()) or (select public.is_staff())');
select pg_temp.policy('loyalty_rewards', 'public_read_active', 'select', 'anon, authenticated', 'active or (select public.is_staff())');
select pg_temp.policy('delivery_zones', 'public_read_active', 'select', 'anon, authenticated', 'active or (select public.is_staff())');
select pg_temp.policy('faqs', 'public_read_active', 'select', 'anon, authenticated', 'active or (select public.is_staff())');
select pg_temp.policy('reviews', 'public_read_approved', 'select', 'anon, authenticated', 'approved or (select public.is_staff())');

-- Accounts
select pg_temp.policy('profiles', 'own_or_staff_read', 'select', 'authenticated', 'id = (select auth.uid()) or (select public.is_staff())');
select pg_temp.policy('profiles', 'own_update', 'update', 'authenticated', 'id = (select auth.uid())', 'id = (select auth.uid())');
select pg_temp.policy('admin_users', 'own_or_admin_read', 'select', 'authenticated', 'user_id = (select auth.uid()) or (select public.is_admin())');
select pg_temp.policy('customers', 'own_or_staff_read', 'select', 'authenticated', 'user_id = (select auth.uid()) or (select public.is_staff())');
select pg_temp.policy('addresses', 'own_or_staff_read', 'select', 'authenticated', 'customer_id = (select public.my_customer_id()) or (select public.is_staff())');

-- Orders (customers: their own; staff: all). Payments and internal notes: staff only.
select pg_temp.policy('orders', 'own_or_staff_read', 'select', 'authenticated', 'customer_id = (select public.my_customer_id()) or (select public.is_staff())');
select pg_temp.policy('order_items', 'own_or_staff_read', 'select', 'authenticated',
  'exists (select 1 from public.orders o where o.id = order_id)');   -- orders RLS applies inside
select pg_temp.policy('order_status_history', 'own_or_staff_read', 'select', 'authenticated',
  'exists (select 1 from public.orders o where o.id = order_id)');

-- Loyalty
select pg_temp.policy('loyalty_accounts', 'own_or_staff_read', 'select', 'authenticated', 'customer_id = (select public.my_customer_id()) or (select public.is_staff())');
select pg_temp.policy('loyalty_transactions', 'own_or_staff_read', 'select', 'authenticated', 'customer_id = (select public.my_customer_id()) or (select public.is_staff())');
select pg_temp.policy('loyalty_redemptions', 'own_or_staff_read', 'select', 'authenticated', 'customer_id = (select public.my_customer_id()) or (select public.is_staff())');

-- Support
select pg_temp.policy('support_tickets', 'own_or_staff_read', 'select', 'authenticated', 'customer_id = (select public.my_customer_id()) or (select public.is_staff())');
select pg_temp.policy('support_messages', 'own_or_staff_read', 'select', 'authenticated',
  'exists (select 1 from public.support_tickets t where t.id = ticket_id)');

-- Staff-only tables
do $$
declare t text;
begin
  foreach t in array array['customer_notes','customer_events','order_notes','payments','discount_codes','discount_redemptions',
    'postcode_rules','delivery_settings','business_settings','email_templates','email_automations','email_logs','price_history',
    'inventory_movements','payment_webhook_events','shopping_carts','cart_items']
  loop
    perform pg_temp.policy(t, 'staff_read', 'select', 'authenticated', '(select public.is_staff())');
  end loop;
end $$;
select pg_temp.policy('audit_logs', 'admin_read', 'select', 'authenticated', '(select public.is_admin())');
-- rate_limits: RLS on, no policy → no browser access at all.

-- ═════════════════════════════ 10. STORAGE ═════════════════════════════
-- Public buckets: files are readable by URL (published images). Only staff can upload/replace/delete.
-- Size and type limits are enforced by Storage itself.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('product-images',  'product-images',  true, 5242880,  array['image/webp', 'image/png', 'image/jpeg', 'image/avif']),
  ('category-images', 'category-images', true, 5242880,  array['image/webp', 'image/png', 'image/jpeg', 'image/avif']),
  ('promotions',      'promotions',      true, 8388608,  array['image/webp', 'image/png', 'image/jpeg', 'image/avif']),
  ('site-assets',     'site-assets',     true, 8388608,  array['image/webp', 'image/png', 'image/jpeg', 'image/avif'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "nachtdraken staff read" on storage.objects;
create policy "nachtdraken staff read" on storage.objects for select to authenticated
  using (bucket_id in ('product-images', 'category-images', 'promotions', 'site-assets') and (select public.is_staff()));
drop policy if exists "nachtdraken staff upload" on storage.objects;
create policy "nachtdraken staff upload" on storage.objects for insert to authenticated
  with check (bucket_id in ('product-images', 'category-images', 'promotions') and (select public.is_staff())
              or bucket_id = 'site-assets' and (select public.is_admin()));
drop policy if exists "nachtdraken staff replace" on storage.objects;
create policy "nachtdraken staff replace" on storage.objects for update to authenticated
  using (bucket_id in ('product-images', 'category-images', 'promotions') and (select public.is_staff())
         or bucket_id = 'site-assets' and (select public.is_admin()))
  with check (bucket_id in ('product-images', 'category-images', 'promotions') and (select public.is_staff())
              or bucket_id = 'site-assets' and (select public.is_admin()));
drop policy if exists "nachtdraken staff delete" on storage.objects;
create policy "nachtdraken staff delete" on storage.objects for delete to authenticated
  using (bucket_id in ('product-images', 'category-images', 'promotions') and (select public.is_staff())
         or bucket_id = 'site-assets' and (select public.is_admin()));

-- ═════════════════════════════ 11. DEFAULT CONFIGURATION ═════════════════════════════
insert into public.delivery_settings (id) values (1) on conflict (id) do nothing;

insert into public.business_settings (key, value) values
  ('store', '{"name":"Nachtdraken","tagline":"Open als de rest dicht is","phone":"","whatsapp":"","email":"","street":"","postcode":"","city":"","kvk":"","btw":""}'),
  ('hours', '{"lastOrderMinutesBeforeClose":15,"days":[{"day":0,"open":"18:00","close":"04:00","closed":false},{"day":1,"open":"18:00","close":"04:00","closed":false},{"day":2,"open":"18:00","close":"04:00","closed":false},{"day":3,"open":"18:00","close":"04:00","closed":false},{"day":4,"open":"18:00","close":"04:00","closed":false},{"day":5,"open":"18:00","close":"05:00","closed":false},{"day":6,"open":"18:00","close":"05:00","closed":false}]}'),
  ('loyalty', '{"enabled":true,"welcomePoints":25,"rewardReminderEnabled":true,"awardOn":"paid"}'),
  ('crm', '{"vipSpentCents":25000,"vipOrders":10,"inactiveDays":45,"newDays":30,"highSpendAovCents":4000}'),
  ('homepage', '{"heroTitle":"De nachtwinkel die naar jóu komt.","heroSubtitle":"Snacks, drinken, boodschappen en meer — binnen ±30 minuten aan de deur. Elke avond tot diep in de nacht.","featuredProductIds":[],"showDeals":true,"showBundles":true,"showNew":true,"showReviews":true,"announcement":""}'),
  ('legal', '{"alcoholSalesEnabled":false,"alcoholLicence":""}')
on conflict (key) do nothing;

insert into public.email_automations (key, enabled, delay_hours, config) values
  ('abandoned_cart', true, 2, '{}'),
  ('reactivation', true, null, '{"days":45}'),
  ('birthday', false, null, '{}')
on conflict (key) do nothing;

insert into public.email_templates (key, name, description, subject, body, enabled, is_marketing, config) values
('order_confirmation', 'Orderbevestiging', 'Na geslaagde betaling. Variabelen: naam, bestelnummer, totaal, adres, verwachte_tijd, volg_url, id_melding, producten_tabel',
 'Bevestiging van je bestelling {{bestelnummer}}',
 E'Hoi {{naam}},\n\nBedankt voor je bestelling bij Nachtdraken! We gaan er meteen mee aan de slag.\n\n**Bestelnummer:** {{bestelnummer}}\n**Bezorgadres:** {{adres}}\n**Verwachte bezorging:** rond {{verwachte_tijd}}\n\n{{producten_tabel}}\n\n{{id_melding}}\n\n[[Volg je bestelling|{{volg_url}}]]\n\nTot zo!\nTeam Nachtdraken',
 true, false, '{}'),
('payment_confirmation', 'Betalingsbevestiging', 'Los betaalbewijs na geslaagde betaling (standaard uit: de orderbevestiging vermeldt de betaling al). Variabelen: naam, bestelnummer, totaal',
 'Betaling ontvangen voor {{bestelnummer}}',
 E'Hoi {{naam}},\n\nWe hebben je betaling van **{{totaal}}** voor bestelling {{bestelnummer}} goed ontvangen.\n\nDit bericht dient als betaalbewijs.\n\nTeam Nachtdraken',
 false, false, '{}'),
('order_status', 'Statusupdate bestelling', 'Bij statuswijziging. In config.statuses staat bij welke statussen een mail gaat (preparing, ready, out_for_delivery, cancelled). Variabelen: naam, bestelnummer, status, volg_url, extra',
 'Je bestelling {{bestelnummer}}: {{status}}',
 E'Hoi {{naam}},\n\nDe status van je bestelling **{{bestelnummer}}** is nu: **{{status}}**.\n\n{{extra}}\n\n[[Bekijk je bestelling|{{volg_url}}]]\n\nTeam Nachtdraken',
 true, false, '{"statuses":["out_for_delivery","cancelled"]}'),
('delivery_confirmation', 'Bezorgbevestiging', 'Als de bestelling is bezorgd. Variabelen: naam, bestelnummer, volg_url',
 'Bezorgd: bestelling {{bestelnummer}}',
 E'Hoi {{naam}},\n\nJe bestelling **{{bestelnummer}}** is bezorgd. Eet smakelijk en geniet ervan!\n\nKlopt er iets niet? Laat het ons binnen 24 uur weten via onze klantenservice, dan lossen we het op.\n\n[[Bekijk je bestelling|{{volg_url}}]]\n\nTeam Nachtdraken',
 true, false, '{}'),
('abandoned_cart', 'Verlaten winkelmandje', 'Marketing: alleen met toestemming. Na X uur (instelling Automatiseringen). Variabelen: naam, producten, mandje_url',
 'Je mandje staat nog klaar 🛒',
 E'Hoi {{naam}},\n\nJe hebt nog iets in je mandje laten liggen: {{producten}}.\n\nWe houden het voor je klaar — bestel en je hebt het binnen een halfuur in huis.\n\n[[Naar mijn mandje|{{mandje_url}}]]',
 true, true, '{}'),
('welcome', 'Welkomstmail', 'Na registratie. Variabelen: naam, punten, winkel_url',
 'Welkom bij Nachtdraken, {{naam}}! 🐉',
 E'Hoi {{naam}},\n\nWelkom bij Nachtdraken — de nachtwinkel die naar jóu komt.\n\nAls welkomstcadeau staan er alvast **{{punten}} spaarpunten** op je account. Je spaart bij elke bestelling verder en wisselt je punten in voor korting.\n\n[[Begin met shoppen|{{winkel_url}}]]',
 true, false, '{}'),
('points_earned', 'Spaarpunten verdiend', 'Als punten van een bestelling zijn bijgeschreven. Variabelen: naam, punten, saldo, account_url',
 'Je hebt {{punten}} spaarpunten verdiend',
 E'Hoi {{naam}},\n\nMet je laatste bestelling heb je **{{punten}} spaarpunten** verdiend. Je saldo is nu **{{saldo}} punten**.\n\n[[Bekijk mijn punten|{{account_url}}]]',
 true, false, '{}'),
('reward_available', 'Beloning beschikbaar', 'Als het saldo genoeg is voor een beloning. Variabelen: naam, saldo, beloning, account_url',
 'Je kunt je punten inwisselen: {{beloning}}',
 E'Hoi {{naam}},\n\nGoed nieuws: met **{{saldo}} punten** kun je nu **{{beloning}}** inwisselen. Kies je beloning bij het afrekenen.\n\n[[Bekijk mijn beloningen|{{account_url}}]]',
 true, false, '{}'),
('promotion', 'Actie / nieuwsbrief', 'Marketing: verstuurd vanuit Campagnes, alleen met toestemming. Variabelen: naam',
 'Nieuwe deals bij Nachtdraken',
 E'Hoi {{naam}},\n\nDeze week hebben we weer scherpe aanbiedingen voor je klaarstaan.\n\n[[Bekijk de aanbiedingen|{{site_url}}/aanbiedingen]]',
 true, true, '{}'),
('reactivation', 'We missen je', 'Marketing: klanten die X dagen niet bestelden (instelling Automatiseringen). Variabelen: naam, winkel_url',
 'We missen je, {{naam}} 🌙',
 E'Hoi {{naam}},\n\nHet is alweer even geleden! Zin in iets lekkers vanavond? We bezorgen tot diep in de nacht.\n\n[[Bekijk wat er nieuw is|{{winkel_url}}]]',
 true, true, '{}'),
('birthday', 'Verjaardag', 'Marketing: op de verjaardag (als geboortedatum bekend en ingeschakeld). config.code = kortingscode. Variabelen: naam, code, winkel_url',
 'Gefeliciteerd, {{naam}}! 🎂',
 E'Hoi {{naam}},\n\nGefeliciteerd met je verjaardag! Vier het met korting: gebruik vandaag de code **{{code}}** bij het afrekenen.\n\n[[Vier het met een bestelling|{{winkel_url}}]]',
 false, true, '{"code":""}'),
('support_received', 'Klantvraag ontvangen', 'Bevestiging contactformulier. Variabelen: naam, ticketnummer, onderwerp',
 'We hebben je vraag ontvangen (#{{ticketnummer}})',
 E'Hoi {{naam}},\n\nBedankt voor je bericht over "{{onderwerp}}". We reageren zo snel mogelijk — tijdens openingstijden meestal binnen een uur.\n\nJe referentienummer is **#{{ticketnummer}}**.\n\nTeam Nachtdraken',
 true, false, '{}'),
('support_reply', 'Antwoord klantenservice', 'Antwoord van een medewerker. Variabelen: naam, ticketnummer, onderwerp, bericht',
 'Re: {{onderwerp}} (#{{ticketnummer}})',
 E'Hoi {{naam}},\n\n{{bericht}}\n\nMet vriendelijke groet,\nTeam Nachtdraken',
 true, false, '{}'),
('support_staff_alert', 'Nieuwe klantvraag (intern)', 'Melding aan de winkel bij een nieuwe klantvraag, naar het e-mailadres uit Winkelgegevens. Variabelen: naam, ticketnummer, onderwerp, categorie, beheer_url',
 'Nieuwe klantvraag #{{ticketnummer}}: {{onderwerp}}',
 E'Er is een nieuwe klantvraag binnengekomen van **{{naam}}** (categorie: {{categorie}}).\n\n**Onderwerp:** {{onderwerp}}\n\n[[Open in het beheerpaneel|{{beheer_url}}]]',
 true, false, '{}')
on conflict (key) do nothing;

