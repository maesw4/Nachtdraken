-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Homepage merchandising: campaign banners with product photography, occasion collections
-- ("Filmavond", "Gameavond", …) and admin-configurable homepage sections.
-- Everything here is managed from /beheer/website; nothing on the homepage is hard-coded.
-- Safe to run more than once.
-- ════════════════════════════════════════════════════════════════════════════════════════════

-- ── 1. Banners (promotions): a small label above the headline, products for the photo
--      composition, and a few more colour themes.
alter table public.promotions add column if not exists eyebrow text not null default '';
alter table public.promotions add column if not exists product_ids uuid[] not null default '{}';
alter table public.promotions drop constraint if exists promotions_theme_check;
alter table public.promotions add constraint promotions_theme_check
  check (theme in ('nacht', 'vuur', 'gloed', 'maan', 'bes', 'mint', 'lucht', 'paars'));
alter table public.promotions drop constraint if exists promotions_product_ids_len;
alter table public.promotions add constraint promotions_product_ids_len check (cardinality(product_ids) <= 6);

-- ── 2. Occasion collections
create table if not exists public.collections (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  title text not null,
  subtitle text not null default '',
  color text not null default '#FFE3C2' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  image_url text,
  product_ids uuid[] not null default '{}' check (cardinality(product_ids) <= 60),
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ── 3. Homepage sections (product rails and the occasions block), in admin-chosen order
create table if not exists public.home_sections (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  subtitle text not null default '',
  -- popular: best sellers (30 days) · deals: active promo prices · new: "Nieuw" label · again: the signed-in
  -- customer's own favourites · bundles: voordeelpakketten · categories: products from category_slugs ·
  -- products: hand-picked product_ids · collection: the products of one collection · occasions: collection tiles
  kind text not null check (kind in ('popular', 'deals', 'new', 'again', 'bundles', 'categories', 'products', 'collection', 'occasions')),
  category_slugs text[] not null default '{}',
  product_ids uuid[] not null default '{}' check (cardinality(product_ids) <= 40),
  collection_id uuid references public.collections (id) on delete set null,
  link text not null default '' check (link = '' or link ~ '^/[^\s]*$'),
  max_items integer not null default 12 check (max_items between 1 and 40),
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['collections', 'home_sections'] loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- RLS: visitors read only active rows; writes only through the admin Edge Function (runs as owner).
alter table public.collections enable row level security;
alter table public.home_sections enable row level security;
revoke all on public.collections, public.home_sections from anon, authenticated;
grant select on public.collections, public.home_sections to anon, authenticated;
drop policy if exists public_read_active on public.collections;
create policy public_read_active on public.collections for select to anon, authenticated using (active or (select public.is_staff()));
drop policy if exists public_read_active on public.home_sections;
create policy public_read_active on public.home_sections for select to anon, authenticated using (active or (select public.is_staff()));

-- ── 4. Read functions
-- Shoppable products for a homepage rail / collection, in the order given (ids) or by relevance.
create or replace function public.merch_products(p_kind text, p_slugs text[], p_ids uuid[], p_max integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_alcohol boolean := coalesce((public.setting('legal') ->> 'alcoholSalesEnabled')::boolean, false);
  v_me uuid := public.my_customer_id();
  v_max integer := least(greatest(coalesce(p_max, 12), 1), 60);
begin
  return coalesce((
    select jsonb_agg(public.product_json(p, c, v_alcohol) order by r.rank)
      from (
        select p.id, row_number() over (order by
                 case when p_kind in ('products', 'collection') then array_position(p_ids, p.id) end,
                 case when p_kind = 'popular' then (select coalesce(sum(oi.qty), 0) from public.order_items oi join public.orders o on o.id = oi.order_id
                       where oi.product_id = p.id and o.payment_status = 'paid' and o.created_at > now() - interval '30 days') end desc nulls last,
                 case when p_kind = 'again' then (select sum(oi.qty) from public.order_items oi join public.orders o on o.id = oi.order_id
                       where oi.product_id = p.id and o.customer_id = v_me and o.payment_status in ('paid', 'partially_refunded')) end desc nulls last,
                 case when p_kind = 'new' then p.created_at end desc,
                 case when p_kind = 'categories' then array_position(p_slugs, c.slug) end,
                 p.featured desc, p.sort, p.name) rank
          from public.products p left join public.product_categories c on c.id = p.category_id
         where p.deleted_at is null and p.available and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
           and (not p.age_restricted or v_alcohol)
           and (p.stock is null or p.stock > 0)
           and case p_kind
                 when 'popular' then not p.is_bundle
                 when 'deals' then public.promo_active(p)
                 when 'new' then p.is_new
                 when 'bundles' then p.is_bundle
                 when 'categories' then c.slug = any (p_slugs)
                 when 'products' then p.id = any (p_ids)
                 when 'collection' then p.id = any (p_ids)
                 when 'again' then v_me is not null and exists (select 1 from public.order_items oi join public.orders o on o.id = oi.order_id
                                     where oi.product_id = p.id and o.customer_id = v_me and o.payment_status in ('paid', 'partially_refunded'))
                 else false end
      ) r join public.products p on p.id = r.id left join public.product_categories c on c.id = p.category_id
     where r.rank <= v_max), '[]');
end $$;

-- Product photos for a banner/collection composition (cut-out packshots), in the order given.
create or replace function public.merch_images(p_ids uuid[], p_max integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  -- Single products first: bundle photos are compositions themselves and look busy in a collage.
  select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'slug', p.slug, 'imageUrl', p.image_url) order by p.is_bundle, array_position(p_ids, p.id)), '[]')
    from (select p.* from public.products p left join public.product_categories c on c.id = p.category_id
           where p.id = any (p_ids) and p.deleted_at is null and p.image_url is not null
             and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
           order by p.is_bundle, array_position(p_ids, p.id) limit p_max) p;
$$;

create or replace function public.collection_json(k public.collections, p_with_products boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', k.id, 'slug', k.slug, 'title', k.title, 'subtitle', k.subtitle, 'color', k.color,
    'imageUrl', k.image_url, 'images', public.merch_images(k.product_ids, 4), 'count', cardinality(k.product_ids))
    || case when p_with_products then jsonb_build_object('products', public.merch_products('collection', '{}', k.product_ids, 60)) else '{}'::jsonb end;
$$;

create or replace function public.get_collection(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.collection_json(k, true) from public.collections k where k.slug = p_slug and k.active;
$$;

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
    'banners', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'eyebrow', b.eyebrow, 'title', b.title, 'subtitle', b.subtitle, 'cta_label', b.cta_label,
                          'cta_href', b.cta_href, 'image_url', b.image_url, 'theme', b.theme, 'products', public.merch_images(b.product_ids, 4)) order by b.sort)
                         from public.promotions b where b.active and (b.starts_at is null or b.starts_at <= now()) and (b.ends_at is null or b.ends_at > now())), '[]'),
    'collections', coalesce((select jsonb_agg(public.collection_json(k, false) order by k.sort, k.title) from public.collections k where k.active), '[]'),
    'sections', coalesce((select jsonb_agg(x.j order by x.sort) from (
        select s.sort, jsonb_build_object('id', s.id, 'kind', s.kind, 'title', s.title, 'subtitle', s.subtitle,
                 'link', coalesce(nullif(s.link, ''), case when k.slug is not null and s.kind = 'collection' then '/collectie/' || k.slug end),
                 'products', case when s.kind = 'occasions' then '[]'::jsonb
                                  else public.merch_products(s.kind, s.category_slugs, coalesce(k.product_ids, s.product_ids), s.max_items) end) j
          from public.home_sections s left join public.collections k on k.id = s.collection_id and k.active and s.kind = 'collection'
         where s.active and (s.kind <> 'collection' or k.id is not null)) x
       where x.j ->> 'kind' = 'occasions' or jsonb_array_length(x.j -> 'products') > 0), '[]'),
    -- Kept for older clients that still read the fixed rails.
    'deals', case when coalesce((hp ->> 'showDeals')::boolean, true) then public.merch_products('deals', '{}', '{}', 12) else '[]' end,
    'bestsellers', public.merch_products('popular', '{}', '{}', 12),
    'featured', coalesce((select jsonb_agg(public.product_json(p, c, v_alcohol) order by coalesce(array_position(v_featured, p.id), 1000), p.sort)
              from public.products p left join public.product_categories c on c.id = p.category_id
             where p.deleted_at is null and coalesce(c.active, true) and coalesce(c.restriction, '') <> 'tobacco'
               and case when coalesce(array_length(v_featured, 1), 0) > 0 then p.id = any (v_featured) else p.featured end), '[]'),
    'fresh', case when coalesce((hp ->> 'showNew')::boolean, true) then public.merch_products('new', '{}', '{}', 24) else '[]' end,
    'bundles', case when coalesce((hp ->> 'showBundles')::boolean, true) then public.merch_products('bundles', '{}', '{}', 12) else '[]' end,
    'again', case when v_me is null then '[]'::jsonb else public.merch_products('again', '{}', '{}', 12) end,
    'reviews', case when coalesce((hp ->> 'showReviews')::boolean, true) then coalesce((select jsonb_agg(jsonb_build_object('author', author, 'city', city, 'rating', rating, 'body', body))
              from (select * from public.reviews where approved order by created_at desc limit 6) r), '[]') else '[]' end,
    'faqs', coalesce((select jsonb_agg(jsonb_build_object('question', question, 'answer', answer) order by sort) from public.faqs where active), '[]'),
    'rating', (select jsonb_build_object('avg', round(avg(rating)::numeric, 1), 'n', count(*)) from public.reviews where approved));
end $$;

revoke execute on function public.merch_products(text, text[], uuid[], integer), public.merch_images(uuid[], integer),
  public.collection_json(public.collections, boolean) from public, anon, authenticated;
revoke execute on function public.get_collection(text) from public;
grant execute on function public.get_collection(text), public.get_home() to anon, authenticated;

-- ── 5. Category names that tell visitors this is a full night shop (only names that were never edited)
update public.product_categories set name = 'Chips & snacks' where slug = 'chips' and name = 'Chips';
update public.product_categories set name = 'Koek & nootjes', description = 'Koekjes, crackers en borrelnootjes.' where slug = 'snacks' and name = 'Snacks';
update public.product_categories set name = 'Broodjes & gebak' where slug = 'broodjes' and name = 'Broodjes';
update public.product_categories set name = 'Snacks & maaltijden' where slug = 'kant-en-klaar' and name = 'Kant-en-klaar';
update public.product_categories set name = 'Boodschappen', description = 'Melk, vla, yoghurt en andere dagelijkse boodschappen.' where slug = 'zuivel' and name = 'Zuivel';
update public.product_categories set name = 'Huishoudelijk' where slug = 'benodigdheden' and name = 'Benodigdheden';

-- ── 6. Starter content (only the first time; the admin changes everything afterwards)
create or replace function pg_temp.ids(p_slugs text[]) returns uuid[] language sql as $$
  select coalesce(array_agg(p.id order by array_position(p_slugs, p.slug)), '{}') from public.products p where p.slug = any (p_slugs);
$$;

do $$
declare v_film uuid;
begin
  if exists (select 1 from public.collections) or exists (select 1 from public.home_sections) then return; end if;

  -- Campaign banners. The older starter banners give way (only while still exactly as seeded).
  update public.promotions set active = false
   where title in ('Filmavond? Geregeld.', 'Spaar voor gratis boodschappen') and cardinality(product_ids) = 0 and image_url is null;
  update public.promotions set sort = 10 where title = '10% korting op je eerste bestelling' and image_url is null;
  insert into public.promotions (eyebrow, title, subtitle, cta_label, cta_href, theme, product_ids, sort) values
    ('Filmavond', 'Filmavond gepland?', 'Chips, cola en iets lekkers erbij. Wij brengen het voordat de film begint.', 'Stel je filmavond samen', '/collectie/filmavond', 'vuur',
      pg_temp.ids(array['pringles-original', 'coca-cola-original-1-liter', 'doritos-nacho-cheese', 'm-m-s-peanut']), 1),
    ('Late night', 'Midnight cravings?', 'Je favoriete snacks? Wij regelen het.', 'Bekijk de snacks', '/collectie/snackmoment', 'paars',
      pg_temp.ids(array['tony-s-chocolonely-melk-hazelnoot', 'ben-jerry-s-chocolate-fudge-brownie-vegan', 'lay-s-naturel', 'haribo-happy-cola']), 2),
    ('Drankjes', 'Drankjes op?', 'Van frisdrank tot energy. Bestel ze gewoon thuis.', 'Shop drankjes', '/winkel/frisdrank', 'lucht',
      pg_temp.ids(array['coca-cola-zero-cafeinevrij-blik', 'fanta-orange-1-5-liter', 'red-bull-energy-drink', 'fuze-tea-peach-hibiscus']), 3),
    ('Gameavond', 'Gameavond zonder snacks?', 'Dat kan natuurlijk niet.', 'Bekijk de aanbiedingen', '/aanbiedingen', 'mint',
      pg_temp.ids(array['monster-energy', 'doritos-nacho-cheese', 'haribo-happy-cola', 'oreo-original']), 4),
    ('Honger?', 'Even geen zin om te koken?', 'Ontdek onze snelle hapjes en lekkere tussendoortjes.', 'Ontdek het assortiment', '/winkel/kant-en-klaar', 'gloed',
      pg_temp.ids(array['dr-oetker-ristorante-pizza-salame', 'schapendonk-saucijzenbroodje', 'knorr-pasta-snack-carbonara', 'dr-oetker-ristorante-pizza-mozzarella']), 5);

  insert into public.collections (slug, title, subtitle, color, product_ids, sort) values
    ('filmavond', 'Filmavond', 'Chips, cola en iets zoets voor bij de film', '#FFB27A',
      pg_temp.ids(array['filmavond-pakket', 'pringles-original', 'doritos-nacho-cheese', 'coca-cola-original-1-liter', 'm-m-s-peanut', 'lay-s-naturel',
                        'tony-s-chocolonely-melk-hazelnoot', 'katja-apekoppen', 'ben-jerry-s-chocolate-fudge-brownie-vegan', 'pepsi-max-blik']), 1),
    ('gameavond', 'Gameavond', 'Energy, chips en snoep voor de lange sessies', '#B6E58C',
      pg_temp.ids(array['gamenacht-pakket', 'monster-energy', 'red-bull-energy-drink', 'doritos-nacho-cheese', 'lay-s-bugles-nacho-cheese', 'haribo-happy-cola',
                        'oreo-original', 'monster-ultra-white', 'pringles-paprika-klein', 'bullit-sugar-free']), 2),
    ('snackmoment', 'Snackmoment', 'Iets hartigs of juist iets zoets', '#FFD6E0',
      pg_temp.ids(array['duyvis-borrelnootjes-provencale', 'wokkels-paprika', 'nibb-it-sticks', 'kitkat-4-finger', 'snickers', 'twix', 'skittles-fruits',
                        'katja-apekoppen', 'venco-kleurendrop', 'lu-prince-chocolade']), 3),
    ('weekend', 'Weekend', 'Frisdrank, partysnacks en ijs voor erbij', '#C9D8FF',
      pg_temp.ids(array['ijs-feestje', 'chio-paprika-party-pack', 'croky-tortilla-chips-paprika', 'fanta-orange-1-5-liter', 'sprite-blik', 'coca-cola-zero-cafeinevrij-blik',
                        'magnum-almond-6-stuks', 'cornetto-classico-6-stuks', 'lipton-ice-tea-sparkling-blik']), 4),
    ('even-snel-boodschappen', 'Even snel boodschappen', 'Melk, ontbijt en dingen die je net mist', '#D9EEF7',
      pg_temp.ids(array['ontbijtredder', 'arla-biologische-halfvolle-melk', 'pasquier-croissants-8-stuks', 'chocomel-halfvol', 'campina-vanillevla', 'arla-skyr-aardbei',
                        'unox-rookworst-extra-mager', 'page-toiletpapier', 'duracell-plus-aa-batterijen-4-stuks', 'tempo-zakdoekjes-box']), 5);

  insert into public.home_sections (kind, title, subtitle, category_slugs, product_ids, link, max_items, sort) values
    ('popular', 'Populair bij Nachtdraken', 'Wat de buurt vanavond bestelt', '{}', '{}', '/winkel?sort=populair', 12, 1),
    ('again', 'Vaak door jou besteld', 'Snel opnieuw in je mandje', '{}', '{}', '', 12, 2),
    ('deals', 'Aanbiedingen', 'Scherp geprijsd, alleen zolang het loopt', '{}', '{}', '/aanbiedingen', 12, 3),
    ('occasions', 'Waar heb je zin in?', 'Alles voor het moment, in één keer besteld', '{}', '{}', '', 12, 4),
    ('categories', 'Snacks voor vanavond', '', array['chips', 'snacks'], '{}', '/winkel/chips', 12, 5),
    ('categories', 'Onze favoriete drankjes', '', array['frisdrank', 'energy'], '{}', '/winkel/frisdrank', 12, 6),
    ('categories', 'Zoetigheid', 'Snoep, chocola en ijs', array['snoep', 'chocolade', 'ijs'], '{}', '/winkel/snoep', 12, 7),
    ('products', 'Late-night essentials', 'Voor als je ’s nachts net iets mist', '{}',
      pg_temp.ids(array['duracell-plus-aa-batterijen-4-stuks', 'page-toiletpapier', 'tempo-zakdoekjes-box', 'oral-b-pro-expert-tandpasta', 'colgate-triple-action-tandpasta',
                        'unox-cup-a-soup-kip', 'spa-reine-mineraalwater', 'arla-biologische-halfvolle-melk', 'axe-provocation-bodyspray']), '/winkel/benodigdheden', 12, 8),
    ('bundles', 'Voordeelpakketten', 'Slim gecombineerd, scherper geprijsd', '{}', '{}', '/winkel/pakketten', 12, 9),
    ('new', 'Nieuw binnen', '', '{}', '{}', '/winkel?new=1', 12, 10);
end $$;

-- ── 7. Headline that says in one line what Nachtdraken is (only while the starter text is unchanged)
update public.business_settings
   set value = value || '{"heroTitle":"Jouw favoriete snacks. Gewoon aan huis bezorgd.","heroSubtitle":"Van een filmavond tot een late-night craving. Bestel je favoriete snacks, drankjes en boodschappen bij Nachtdraken."}'::jsonb
 where key = 'homepage' and value ->> 'heroTitle' = 'De nachtwinkel die naar jóu komt.';
