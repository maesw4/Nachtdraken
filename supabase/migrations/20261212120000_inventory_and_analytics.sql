-- Inventory statuses + privacy-friendly website analytics.
--
-- INVENTORY
--   • products.low_stock_threshold: "Bijna uitverkocht" from this many items (was fixed at 5).
--   • products.hide_when_sold_out: the administrator can take sold-out products out of the catalogue and search.
--   • stock_status(p): op_voorraad | bijna_uitverkocht | uitverkocht | niet_beschikbaar (derived, never stored, so a
--     product is automatically available again as soon as stock is added).
--   • order_items.restocked: whether that line's items went back into stock (cancellation, failed payment, refund
--     with return, refused ID check). Prevents counting the same items back twice.
--   Overselling is prevented in create-order: products are locked (SELECT … FOR UPDATE), stock is checked and
--   decremented in one transaction, and products.stock has CHECK (stock >= 0) as the last line of defence.
--
-- ANALYTICS (only for visitors who accepted analytics in the cookie banner)
--   • analytics_sessions: one anonymous browser session (random id generated in the browser; no account, name,
--     e-mail, address or IP address is stored).
--   • analytics_events: page views (with active time on the page), product views/clicks, cart changes, checkout
--     starts; 'purchase' and 'order_completed' are written ONLY by the server when a payment is confirmed.
--   • orders.analytics_session: the anonymous session that placed the order, kept only until the payment outcome
--     is known (then cleared), so the funnel can count completed orders without linking analytics to customers.
--   Nobody can read these tables through the API (RLS on, no policies, no grants). Writes go through the `track`
--   Edge Function (validated, rate limited); the dashboard reads aggregates via admin-management (admins only).

-- ═════════════════════════════ INVENTORY ═════════════════════════════
alter table public.products
  add column if not exists low_stock_threshold integer not null default 5 check (low_stock_threshold between 0 and 100000),
  add column if not exists hide_when_sold_out boolean not null default false;
alter table public.order_items add column if not exists restocked boolean not null default false;

-- Lines of orders that already released their stock before this migration (cancelled / failed payment).
update public.order_items oi set restocked = true
  from public.orders o where o.id = oi.order_id and o.status in ('cancelled', 'payment_failed') and not oi.restocked;

create or replace function public.stock_status(p public.products) returns text
language sql stable set search_path = '' as $$
  select case when not p.available then 'niet_beschikbaar'
              when p.stock is not null and p.stock <= 0 then 'uitverkocht'
              when p.stock is not null and p.stock <= p.low_stock_threshold then 'bijna_uitverkocht'
              else 'op_voorraad' end;
$$;

-- False only for sold-out products the administrator chose to hide.
create or replace function public.product_listed(p public.products) returns boolean
language sql stable set search_path = '' as $$
  select not (p.hide_when_sold_out and p.stock is not null and p.stock <= 0);
$$;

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
    'lowStock', case when p.stock is not null and p.stock > 0 and p.stock <= p.low_stock_threshold then p.stock end,
    'stockStatus', public.stock_status(p),
    'maxQty', case when p.stock is not null then least(99, greatest(0, p.stock)) else 99 end,
    'ageRestricted', p.age_restricted, 'isBundle', p.is_bundle, 'isNew', p.is_new, 'featured', p.featured, 'tags', to_jsonb(p.tags));
end $$;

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
     where p.deleted_at is null and public.product_listed(p) and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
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
         where p.deleted_at is null and public.product_listed(p) and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
           and (p.name ilike '%' || v_esc || '%' or array_to_string(p.tags, ' ') ilike '%' || v_esc || '%')
         order by (p.name ilike v_esc || '%') desc, p.available desc, p.name limit 8) s), '[]'),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('slug', slug, 'name', name)) from (
        select slug, name from public.product_categories where active and coalesce(restriction, '') <> 'tobacco'
           and name ilike '%' || v_esc || '%' limit 3) s), '[]'));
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
        select r.* from public.products r where r.category_id = p.category_id and r.id <> p.id and r.deleted_at is null and r.available and (r.stock is null or r.stock > 0)
         order by r.featured desc, random() limit 8) r), '[]'),
    'bundleItems', coalesce((select jsonb_agg(jsonb_build_object('name', pr.name, 'slug', pr.slug, 'qty', b.qty))
                               from public.bundle_items b join public.products pr on pr.id = b.product_id where b.bundle_id = p.id), '[]'));
end $$;


-- ═════════════════════════════ ANALYTICS ═════════════════════════════
create table if not exists public.analytics_sessions (
  id uuid primary key,                                   -- random, generated in the browser
  visitor_id uuid,                                       -- random, kept in the browser to estimate unique/returning visitors
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ended_at timestamptz,
  active_seconds integer not null default 0 check (active_seconds >= 0),   -- visible + recently used, not wall-clock time
  page_views integer not null default 0,
  event_count integer not null default 0,
  device text not null default 'desktop' check (device in ('mobile', 'tablet', 'desktop')),
  landing_path text not null default '/',
  referrer_host text,                                    -- host only (e.g. www.google.com), never the full URL
  is_returning boolean not null default false
);
create index if not exists analytics_sessions_started_idx on public.analytics_sessions (started_at);
create index if not exists analytics_sessions_visitor_idx on public.analytics_sessions (visitor_id);

create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.analytics_sessions (id) on delete cascade,
  type text not null check (type in ('page_view', 'product_view', 'product_click', 'add_to_cart', 'remove_from_cart',
                                     'checkout_started', 'purchase', 'order_completed')),
  view_id uuid unique,                                   -- page_view only: lets the browser add active time to this view
  path text,                                             -- pathname only, no query string
  product_id uuid references public.products (id) on delete set null,
  qty integer,
  active_seconds integer not null default 0 check (active_seconds >= 0),
  list text,                                             -- where a product was clicked: home, winkel, zoeken, collectie, …
  created_at timestamptz not null default now()
);
create index if not exists analytics_events_created_idx on public.analytics_events (created_at);
create index if not exists analytics_events_type_created_idx on public.analytics_events (type, created_at);
create index if not exists analytics_events_session_idx on public.analytics_events (session_id);
create index if not exists analytics_events_product_idx on public.analytics_events (product_id, type) where product_id is not null;

alter table public.analytics_sessions enable row level security;
alter table public.analytics_events enable row level security;
revoke all on public.analytics_sessions, public.analytics_events from public, anon, authenticated;

alter table public.orders add column if not exists analytics_session uuid;

-- Aggregated report for the beheer dashboard. Called by admin-management (admins only); not callable through the API.
create or replace function public.analytics_report(p_from timestamptz, p_to timestamptz, p_bucket text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_bucket text := case when p_bucket in ('hour', 'day', 'week') then p_bucket else 'day' end;
  r jsonb;
begin
  with
  s as (select * from public.analytics_sessions where started_at >= p_from and started_at < p_to),
  e as (select ev.* from public.analytics_events ev join s on s.id = ev.session_id),
  paid as (
    select o.id, o.total_cents - coalesce((select sum(py.refunded_cents) from public.payments py where py.order_id = o.id and py.status = 'paid'), 0) as net_cents,
           o.paid_at
      from public.orders o
     where o.paid_at >= p_from and o.paid_at < p_to and o.payment_status in ('paid', 'partially_refunded', 'refunded') and o.status <> 'cancelled'),
  sold as (
    select oi.product_id, sum(oi.qty)::int as units, count(distinct oi.order_id)::int as orders
      from public.order_items oi join paid on paid.id = oi.order_id where oi.product_id is not null group by oi.product_id),
  sess_flags as (
    select s.id,
           bool_or(e.type = 'product_view') as viewed, bool_or(e.type = 'add_to_cart') as carted,
           bool_or(e.type = 'checkout_started') as checkout, bool_or(e.type = 'order_completed') as ordered
      from s left join e on e.session_id = s.id group by s.id),
  buckets as (
    select generate_series(date_trunc(v_bucket, p_from at time zone 'Europe/Amsterdam'),
                           date_trunc(v_bucket, (p_to - interval '1 second') at time zone 'Europe/Amsterdam'),
                           ('1 ' || v_bucket)::interval) as b),
  prod as (
    select p.id, p.name, p.slug, p.image_url, c.name as category,
           count(*) filter (where e.type = 'product_view')::int as views,
           count(*) filter (where e.type = 'product_click')::int as clicks,
           coalesce(sum(e.qty) filter (where e.type = 'add_to_cart'), 0)::int as added,
           coalesce(sum(e.qty) filter (where e.type = 'remove_from_cart'), 0)::int as removed,
           count(distinct e.session_id) filter (where e.type = 'product_view')::int as view_sessions,
           count(distinct e.session_id) filter (where e.type = 'purchase')::int as buy_sessions
      from e join public.products p on p.id = e.product_id left join public.product_categories c on c.id = p.category_id
     group by p.id, p.name, p.slug, p.image_url, c.name)
  select jsonb_build_object(
    'overview', (select jsonb_build_object(
        'visits', (select count(*) from s),
        'visitors', (select count(distinct coalesce(visitor_id, id)) from s),
        'returningVisits', (select count(*) from s where is_returning),
        'pageViews', (select count(*) from e where type = 'page_view'),
        'avgSessionSeconds', (select coalesce(round(avg(active_seconds)), 0) from s),
        'productViews', (select count(*) from e where type = 'product_view'),
        'orders', (select count(*) from paid),
        'trackedOrders', (select count(*) from sess_flags where ordered),
        'revenueCents', (select coalesce(sum(net_cents), 0) from paid),
        'conversion', (select case when count(*) = 0 then 0 else round(100.0 * count(*) filter (where ordered) / count(*), 1) end from sess_flags),
        'checkoutAbandonment', (select case when count(*) filter (where checkout) = 0 then 0
                                       else round(100.0 * count(*) filter (where checkout and not ordered) / count(*) filter (where checkout), 1) end from sess_flags))),
    'devices', (select coalesce(jsonb_object_agg(device, n), '{}') from (select device, count(*) n from s group by device) d),
    'series', (select coalesce(jsonb_agg(jsonb_build_object(
        'at', to_char(bk.b, 'YYYY-MM-DD"T"HH24:MI'),
        'visits', (select count(*) from s where date_trunc(v_bucket, s.started_at at time zone 'Europe/Amsterdam') = bk.b),
        'visitors', (select count(distinct coalesce(visitor_id, id)) from s where date_trunc(v_bucket, s.started_at at time zone 'Europe/Amsterdam') = bk.b),
        'avgSessionSeconds', (select coalesce(round(avg(active_seconds)), 0) from s where date_trunc(v_bucket, s.started_at at time zone 'Europe/Amsterdam') = bk.b),
        'pageViews', (select count(*) from e where e.type = 'page_view' and date_trunc(v_bucket, e.created_at at time zone 'Europe/Amsterdam') = bk.b),
        'productViews', (select count(*) from e where e.type = 'product_view' and date_trunc(v_bucket, e.created_at at time zone 'Europe/Amsterdam') = bk.b),
        'productClicks', (select count(*) from e where e.type = 'product_click' and date_trunc(v_bucket, e.created_at at time zone 'Europe/Amsterdam') = bk.b),
        'addToCart', (select count(*) from e where e.type = 'add_to_cart' and date_trunc(v_bucket, e.created_at at time zone 'Europe/Amsterdam') = bk.b),
        'orders', (select count(*) from paid where date_trunc(v_bucket, paid.paid_at at time zone 'Europe/Amsterdam') = bk.b),
        'revenueCents', (select coalesce(sum(net_cents), 0) from paid where date_trunc(v_bucket, paid.paid_at at time zone 'Europe/Amsterdam') = bk.b)
      ) order by bk.b), '[]') from buckets bk),
    'funnel', (select jsonb_build_object('visits', count(*), 'productViews', count(*) filter (where viewed), 'addToCart', count(*) filter (where carted),
                                         'checkout', count(*) filter (where checkout), 'orders', count(*) filter (where ordered)) from sess_flags),
    'pages', (select coalesce(jsonb_agg(x order by (x ->> 'views')::int desc), '[]') from (
        select jsonb_build_object('path', path, 'views', count(*), 'avgSeconds', round(avg(active_seconds))) x
          from e where type = 'page_view' group by path order by count(*) desc limit 15) t),
    'categories', (select coalesce(jsonb_agg(x order by (x ->> 'views')::int desc), '[]') from (
        select jsonb_build_object('name', coalesce(category, 'Zonder categorie'), 'views', sum(views), 'added', sum(added)) x
          from prod group by category order by sum(views) desc limit 12) t),
    'products', (select coalesce(jsonb_agg(x order by (x ->> 'views')::int desc, (x ->> 'sold')::int desc), '[]') from (
        select jsonb_build_object('id', coalesce(prod.id, p.id), 'name', coalesce(prod.name, p.name), 'slug', coalesce(prod.slug, p.slug),
                 'imageUrl', coalesce(prod.image_url, p.image_url), 'category', prod.category,
                 'views', coalesce(prod.views, 0), 'clicks', coalesce(prod.clicks, 0), 'added', coalesce(prod.added, 0), 'removed', coalesce(prod.removed, 0),
                 'sold', coalesce(sold.units, 0), 'orders', coalesce(sold.orders, 0),
                 'conversion', case when coalesce(prod.view_sessions, 0) = 0 then null else round(100.0 * prod.buy_sessions / prod.view_sessions, 1) end) x
          from prod full join sold on sold.product_id = prod.id left join public.products p on p.id = sold.product_id
         order by coalesce(prod.views, 0) desc limit 300) t),
    'trackingSince', (select min(started_at) from public.analytics_sessions)
  ) into r;
  return r;
end $$;
revoke execute on function public.analytics_report(timestamptz, timestamptz, text) from public, anon, authenticated;
revoke execute on function public.stock_status(public.products), public.product_listed(public.products) from public, anon, authenticated;
