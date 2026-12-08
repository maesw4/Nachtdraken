-- Nachtdraken core schema. All money in euro cents (integer). All timestamps timestamptz (UTC);
-- the UI renders them in Europe/Amsterdam.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ───────────── Auth ─────────────
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','staff','admin')),
  name text NOT NULL DEFAULT '',
  email_verified_at timestamptz,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE auth_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE login_attempts (
  key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_idx ON login_attempts(key, created_at);

-- ───────────── CRM: customers (registered + guest) ─────────────
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  email text NOT NULL,
  name text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  birth_date date,
  is_guest boolean NOT NULL DEFAULT true,
  email_verified boolean NOT NULL DEFAULT false,
  marketing_consent boolean NOT NULL DEFAULT false,
  marketing_consent_at timestamptz,
  marketing_consent_source text,
  unsubscribe_token text NOT NULL DEFAULT encode(gen_random_bytes(18), 'hex'),
  points_balance integer NOT NULL DEFAULT 0,
  merged_into uuid REFERENCES customers(id),
  status text NOT NULL DEFAULT 'actief' CHECK (status IN ('actief','geblokkeerd')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- One guest profile per e-mail address; registered profiles are keyed by user_id.
CREATE UNIQUE INDEX customers_guest_email_uq ON customers (lower(email)) WHERE user_id IS NULL AND merged_into IS NULL;
CREATE INDEX customers_email_idx ON customers (lower(email));

CREATE TABLE customer_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customer_events (
  id bigserial PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type text NOT NULL,
  summary text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_events_idx ON customer_events(customer_id, created_at DESC);

CREATE TABLE addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT 'Thuis',
  postcode text NOT NULL,
  house_number text NOT NULL,
  addition text NOT NULL DEFAULT '',
  street text NOT NULL,
  city text NOT NULL,
  lat double precision,
  lng double precision,
  instructions text NOT NULL DEFAULT '',
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Catalogue ─────────────
CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '#EDEAE3',
  image_url text,
  -- 'alcohol' → 18+ flow; 'tobacco' → never sellable online in NL (blocked server-side)
  restriction text CHECK (restriction IN ('alcohol','tobacco')),
  sort integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  promo_price_cents integer CHECK (promo_price_cents >= 0),
  promo_starts_at timestamptz,
  promo_ends_at timestamptz,
  deposit_cents integer NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
  unit_label text NOT NULL DEFAULT '',
  unit_price_label text NOT NULL DEFAULT '',
  points integer NOT NULL DEFAULT 0 CHECK (points >= 0),
  image_url text,
  stock integer,                 -- NULL = not tracked
  available boolean NOT NULL DEFAULT true,
  age_restricted boolean NOT NULL DEFAULT false,
  is_bundle boolean NOT NULL DEFAULT false,
  featured boolean NOT NULL DEFAULT false,
  is_new boolean NOT NULL DEFAULT false,
  tags text[] NOT NULL DEFAULT '{}',
  sort integer NOT NULL DEFAULT 0,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_cat_idx ON products(category_id) WHERE deleted_at IS NULL;

CREATE TABLE bundle_items (
  bundle_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty integer NOT NULL DEFAULT 1 CHECK (qty > 0),
  PRIMARY KEY (bundle_id, product_id)
);

-- Needed for the EU Omnibus rule: a "van"-price must be the lowest price of the last 30 days.
CREATE TABLE price_history (
  id bigserial PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  price_cents integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Carts (server-side, for persistence + abandoned-cart flow) ─────────────
CREATE TABLE carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  email text,
  discount_code text,
  reward_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  abandoned_email_at timestamptz,
  converted_order_id uuid
);
CREATE TABLE cart_items (
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty integer NOT NULL CHECK (qty > 0 AND qty <= 99),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cart_id, product_id)
);

-- ───────────── Promotions & loyalty ─────────────
CREATE TABLE discount_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  description text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('percent','fixed','free_delivery')),
  value integer NOT NULL DEFAULT 0 CHECK (value >= 0),   -- percent (0-100) or cents
  min_order_cents integer NOT NULL DEFAULT 0,
  starts_at timestamptz,
  ends_at timestamptz,
  max_uses integer,
  max_uses_per_customer integer,
  first_order_only boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX discount_codes_code_uq ON discount_codes (upper(code));

CREATE TABLE loyalty_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  points_cost integer NOT NULL CHECK (points_cost > 0),
  discount_cents integer NOT NULL CHECK (discount_cents > 0),
  active boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0
);

-- ───────────── Delivery ─────────────
-- Concentric rings around the shop location (settings.delivery.origin). First matching ring wins.
CREATE TABLE delivery_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  max_distance_m integer NOT NULL CHECK (max_distance_m > 0),
  fee_cents integer NOT NULL DEFAULT 0,
  min_order_cents integer NOT NULL DEFAULT 0,
  eta_minutes integer NOT NULL DEFAULT 30,
  active boolean NOT NULL DEFAULT true
);
-- Optional postcode overrides on PC4 level: 'allow' forces in-area, 'deny' forces out-of-area.
CREATE TABLE postcode_rules (
  pc4 text PRIMARY KEY CHECK (pc4 ~ '^[1-9][0-9]{3}$'),
  rule text NOT NULL CHECK (rule IN ('allow','deny')),
  note text NOT NULL DEFAULT ''
);

-- ───────────── Orders ─────────────
CREATE SEQUENCE order_number_seq START 1001;

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  cart_id uuid REFERENCES carts(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN
    ('awaiting_payment','new','preparing','ready','out_for_delivery','delivered','cancelled','payment_failed')),
  payment_status text NOT NULL DEFAULT 'open' CHECK (payment_status IN
    ('open','paid','failed','expired','canceled','refunded','partially_refunded')),
  payment_method text NOT NULL,
  access_token_hash text NOT NULL,
  contact_name text NOT NULL,
  contact_email text NOT NULL,
  contact_phone text NOT NULL,
  postcode text NOT NULL,
  house_number text NOT NULL,
  addition text NOT NULL DEFAULT '',
  street text NOT NULL,
  city text NOT NULL,
  lat double precision,
  lng double precision,
  distance_m integer,
  zone_id uuid REFERENCES delivery_zones(id),
  instructions text NOT NULL DEFAULT '',
  items_total_cents integer NOT NULL,
  deposit_total_cents integer NOT NULL DEFAULT 0,
  discount_code_id uuid REFERENCES discount_codes(id),
  code_discount_cents integer NOT NULL DEFAULT 0,
  reward_id uuid REFERENCES loyalty_rewards(id),
  reward_discount_cents integer NOT NULL DEFAULT 0,
  points_redeemed integer NOT NULL DEFAULT 0,
  delivery_fee_cents integer NOT NULL DEFAULT 0,
  total_cents integer NOT NULL CHECK (total_cents >= 0),
  points_to_earn integer NOT NULL DEFAULT 0,
  contains_age_restricted boolean NOT NULL DEFAULT false,
  declared_birth_date date,
  id_check_status text NOT NULL DEFAULT 'niet_nodig' CHECK (id_check_status IN ('niet_nodig','vereist','gecontroleerd','geweigerd')),
  id_checked_by uuid REFERENCES users(id),
  id_checked_at timestamptz,
  estimated_delivery_at timestamptz,
  cancel_reason text,
  marketing_opt_in boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_customer_idx ON orders(customer_id, created_at DESC);
CREATE INDEX orders_status_idx ON orders(status, created_at DESC);

CREATE TABLE order_items (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  name text NOT NULL,
  unit_label text NOT NULL DEFAULT '',
  unit_price_cents integer NOT NULL,
  original_price_cents integer NOT NULL,
  deposit_cents integer NOT NULL DEFAULT 0,
  qty integer NOT NULL CHECK (qty > 0),
  points_each integer NOT NULL DEFAULT 0,
  line_total_cents integer NOT NULL,
  age_restricted boolean NOT NULL DEFAULT false
);

CREATE TABLE order_status_history (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL,
  note text NOT NULL DEFAULT '',
  user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider text NOT NULL,                     -- 'mollie' | 'test'
  provider_payment_id text NOT NULL UNIQUE,
  status text NOT NULL,
  method text,
  amount_cents integer NOT NULL,
  refunded_cents integer NOT NULL DEFAULT 0,
  checkout_url text,
  raw jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE discount_redemptions (
  id bigserial PRIMARY KEY,
  code_id uuid NOT NULL REFERENCES discount_codes(id),
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  released boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Points ledger. points_balance on customers is maintained in the same transaction.
-- idempotency_key makes every movement unique (e.g. 'earn:<order>', 'redeem:<order>').
CREATE TABLE points_transactions (
  id bigserial PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers(id),
  order_id uuid REFERENCES orders(id),
  type text NOT NULL CHECK (type IN ('earn','redeem','redeem_reversal','earn_reversal','adjustment')),
  points integer NOT NULL CHECK (points <> 0),
  description text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX points_tx_customer_idx ON points_transactions(customer_id, created_at DESC);

-- ───────────── Content & settings ─────────────
CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE banners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  subtitle text NOT NULL DEFAULT '',
  cta_label text NOT NULL DEFAULT '',
  cta_href text NOT NULL DEFAULT '/winkel',
  image_url text,
  theme text NOT NULL DEFAULT 'nacht' CHECK (theme IN ('nacht','vuur','gloed','maan')),
  active boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  starts_at timestamptz,
  ends_at timestamptz
);

CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author text NOT NULL,
  city text NOT NULL DEFAULT '',
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body text NOT NULL,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE faqs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question text NOT NULL,
  answer text NOT NULL,
  sort integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);

-- ───────────── E-mail ─────────────
CREATE TABLE email_templates (
  key text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  subject text NOT NULL,
  body text NOT NULL,             -- markdown-light text with {{variables}}
  enabled boolean NOT NULL DEFAULT true,
  is_marketing boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_key text,
  to_email text NOT NULL,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  subject text NOT NULL,
  html text NOT NULL,
  text_body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','skipped','logged')),
  provider_message_id text,
  error text,
  attempts integer NOT NULL DEFAULT 0,
  dedupe_key text UNIQUE,
  send_after timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX email_queue_idx ON email_messages(status, send_after);

-- ───────────── Support ─────────────
CREATE SEQUENCE ticket_number_seq START 501;
CREATE TABLE support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number integer NOT NULL DEFAULT nextval('ticket_number_seq') UNIQUE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'algemeen',
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_behandeling','gesloten')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE support_messages (
  id bigserial PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  from_staff boolean NOT NULL DEFAULT false,
  user_id uuid REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Server-side rate limiting buckets (contact form, delivery checks, …)
CREATE TABLE rate_limits (
  key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rate_limits_idx ON rate_limits(key, created_at);

-- CRM analytics view: per-customer aggregates over qualifying (paid, not cancelled) orders.
CREATE VIEW customer_stats AS
SELECT c.id AS customer_id,
       count(o.id) FILTER (WHERE o.payment_status = 'paid' AND o.status <> 'cancelled') AS order_count,
       coalesce(sum(o.total_cents) FILTER (WHERE o.payment_status = 'paid' AND o.status <> 'cancelled'), 0)::bigint AS total_spent_cents,
       max(o.created_at) FILTER (WHERE o.payment_status = 'paid') AS last_order_at,
       min(o.created_at) FILTER (WHERE o.payment_status = 'paid') AS first_order_at
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
GROUP BY c.id;
