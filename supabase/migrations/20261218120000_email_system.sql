-- NACHTDRAKEN — transactional e-mail system (Resend)
--
-- Builds on the existing outbox (email_logs + email_templates + worker in _shared/email.ts):
--   * delivery statuses from Resend webhooks (delivered / bounced / complained) + a dedupe table for webhook calls
--   * auth e-mails (verification, password reset, e-mail change…) are rendered and sent by the auth-email
--     Edge Function (Supabase "Send Email Hook"); their links are generated and validated by Supabase Auth
--   * the welcome e-mail is sent once, after the address has been verified (was: at sign-up)
--   * refunds are recorded per provider refund; the "refund processed" e-mail waits for the provider's confirmation
--   * separate, branded templates per order step

-- ───── email_logs: statuses, delivery tracking, manual resends ─────
alter table public.email_logs drop constraint if exists email_logs_status_check;
alter table public.email_logs add constraint email_logs_status_check
  check (status in ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped', 'logged'));
alter table public.email_logs add column if not exists delivered_at timestamptz;
alter table public.email_logs add column if not exists last_event text;
alter table public.email_logs add column if not exists last_event_at timestamptz;
alter table public.email_logs add column if not exists resent_from uuid references public.email_logs (id) on delete set null;
-- Auth e-mails contain one-time login/verification links. The real content is kept here only until it was sent
-- (needed for a retry) and then wiped; subject/html/text_body hold a copy with the links removed, so nobody with
-- access to the beheerpaneel can use a customer's link.
alter table public.email_logs add column if not exists secure_content jsonb;
-- Staff may read email_logs through the API (RLS policy staff_read), but never secure_content: column rights.
revoke select on public.email_logs from authenticated;
grant select (id, template_key, to_email, customer_id, order_id, vars, raw_vars, subject, html, text_body, status, provider_message_id,
              error, attempts, dedupe_key, send_after, created_at, sent_at, delivered_at, last_event, last_event_at, resent_from)
  on public.email_logs to authenticated;
create index if not exists email_logs_provider_msg_idx on public.email_logs (provider_message_id) where provider_message_id is not null;
create index if not exists email_logs_order_idx on public.email_logs (order_id, created_at desc) where order_id is not null;
create index if not exists email_logs_to_idx on public.email_logs (lower(to_email), created_at desc);

-- Every verified Resend webhook call, keyed on its svix-id: a retried or replayed call is recognised and ignored.
create table if not exists public.email_webhook_events (
  id text primary key,
  type text not null,
  provider_message_id text,
  payload jsonb not null default '{}',
  received_at timestamptz not null default now()
);
alter table public.email_webhook_events enable row level security;
revoke all on public.email_webhook_events from public, anon, authenticated;

-- ───── refunds as the provider sees them ─────
create table if not exists public.payment_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  payment_id uuid not null references public.payments (id) on delete cascade,
  provider_refund_id text not null unique,
  amount_cents integer not null check (amount_cents > 0),
  status text not null check (status in ('queued', 'pending', 'processing', 'refunded', 'failed', 'canceled')),
  description text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmed_at timestamptz
);
create index if not exists payment_refunds_order_idx on public.payment_refunds (order_id, created_at);
alter table public.payment_refunds enable row level security;
revoke all on public.payment_refunds from public, anon, authenticated;

-- ───── welcome e-mail: once per customer, after verification ─────
create or replace function public.queue_welcome_email(p_customer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c record; v_loyalty jsonb; v_points int; r record;
begin
  select id, email, name into c from public.customers where id = p_customer;
  if c.id is null then return; end if;
  select value into v_loyalty from public.business_settings where key = 'loyalty';
  select coalesce(sum(points), 0)::int into v_points from public.loyalty_transactions where customer_id = p_customer and type = 'welcome';
  select name, points_cost into r from public.loyalty_rewards where active order by points_cost limit 1;
  insert into public.email_logs (template_key, to_email, customer_id, vars, dedupe_key)
  values ('welcome', lower(c.email), c.id,
          jsonb_build_object(
            'naam', coalesce(nullif(split_part(c.name, ' ', 1), ''), 'daar'),
            'punten', v_points,
            'welkomst_zin', case when v_points > 0 then 'Als welkomstcadeau staan er al **' || v_points || ' spaarpunten** op je account.' else '' end,
            'beloning_zin', case when r.name is not null and coalesce((v_loyalty ->> 'enabled')::boolean, true)
                                 then ', bijvoorbeeld ' || r.name || ' voor ' || r.points_cost || ' punten' else '' end,
            'winkel_url', '{{site_url}}/winkel'),
          'welcome:' || c.id)
  on conflict (dedupe_key) do nothing;
end $$;
revoke all on function public.queue_welcome_email(uuid) from public, anon, authenticated;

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

  -- The welcome e-mail is sent once the address is verified (handle_user_email_confirmed). Accounts that are
  -- created already confirmed (confirmation switched off, or created by an admin) get it right away.
  if new.email_confirmed_at is not null then perform public.queue_welcome_email(v_customer); end if;
  return new;
end $$;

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
    if old.email_confirmed_at is null then perform public.queue_welcome_email(v_customer); end if;   -- first verification only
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

-- ───── templates ─────
-- New templates (an existing key is left alone).
insert into public.email_templates (key, name, description, subject, body, enabled, is_marketing, config) values
('auth_signup', E'Account bevestigen', E'Bij registratie: bevestigingslink van Supabase Auth. Variabelen: naam, link, geldigheid', E'Bevestig je e-mailadres – Nachtdraken', E'# Welkom bij Nachtdraken!\n\nHoi {{naam}},\n\nLeuk dat je er bent! Bevestig je e-mailadres om je account te activeren en toegang te krijgen tot je persoonlijke Nachtdraken-account.\n\n[[E-mailadres bevestigen|{{link}}]]\n\nDe link is {{geldigheid}} geldig en werkt één keer. Verlopen? Log in op de website en vraag een nieuwe bevestigingsmail aan.\n\nHeb je geen account aangemaakt? Dan kun je deze e-mail negeren. Er gebeurt niets.', true, false, '{}'),
('auth_recovery', E'Wachtwoord herstellen', E'Bij "Wachtwoord vergeten". Variabelen: naam, link, geldigheid', E'Stel een nieuw wachtwoord in – Nachtdraken', E'# Nieuw wachtwoord instellen\n\nHoi {{naam}},\n\nWe kregen een verzoek om het wachtwoord van je Nachtdraken-account te herstellen. Klik op de knop om een nieuw wachtwoord te kiezen.\n\n[[Nieuw wachtwoord instellen|{{link}}]]\n\nDe link is {{geldigheid}} geldig en werkt één keer.\n\nHeb jij dit niet aangevraagd? Negeer deze e-mail dan gerust; je huidige wachtwoord blijft gewoon werken.', true, false, '{}'),
('auth_magiclink', E'Inloglink', E'Inloggen met een link per e-mail. Variabelen: naam, link, code, geldigheid', E'Je inloglink – Nachtdraken', E'# Log in bij Nachtdraken\n\nHoi {{naam}},\n\nKlik op de knop om in te loggen. Je hoeft geen wachtwoord in te vullen.\n\n[[Inloggen|{{link}}]]\n\nDe link is {{geldigheid}} geldig en werkt één keer. Heb jij niet geprobeerd in te loggen? Dan kun je deze e-mail negeren.', true, false, '{}'),
('auth_invite', E'Uitnodiging', E'Als een beheerder iemand uitnodigt. Variabelen: link, geldigheid', E'Je bent uitgenodigd voor Nachtdraken', E'# Je bent uitgenodigd\n\nHoi,\n\nJe bent uitgenodigd om een account bij Nachtdraken te gebruiken. Klik op de knop om je uitnodiging te accepteren.\n\n[[Uitnodiging accepteren|{{link}}]]\n\nDe link is {{geldigheid}} geldig.', true, false, '{}'),
('auth_email_change', E'E-mailadres wijzigen (nieuw adres)', E'Naar het NIEUWE adres bij een e-mailwijziging. Variabelen: naam, link, nieuw_email, geldigheid', E'Bevestig je nieuwe e-mailadres – Nachtdraken', E'# Bevestig je nieuwe e-mailadres\n\nHoi {{naam}},\n\nJe wilt je Nachtdraken-account voortaan gebruiken met **{{nieuw_email}}**. Bevestig dat dit adres van jou is.\n\n[[Nieuw e-mailadres bevestigen|{{link}}]]\n\nDe link is {{geldigheid}} geldig. Heb jij dit niet aangevraagd? Negeer deze e-mail dan.', true, false, '{}'),
('auth_email_change_current', E'E-mailadres wijzigen (huidig adres)', E'Naar het HUIDIGE adres bij een e-mailwijziging (beveiligde wijziging). Variabelen: naam, link, nieuw_email, geldigheid', E'Bevestig de wijziging van je e-mailadres – Nachtdraken', E'# Wijziging van je e-mailadres\n\nHoi {{naam}},\n\nEr is gevraagd om het e-mailadres van je Nachtdraken-account te wijzigen naar **{{nieuw_email}}**. Was jij dat? Bevestig het dan hieronder.\n\n[[Wijziging bevestigen|{{link}}]]\n\nWas jij dit niet? Klik dan niet op de knop en verander voor de zekerheid je wachtwoord.', true, false, '{}'),
('auth_reauthentication', E'Verificatiecode', E'Code om een gevoelige wijziging te bevestigen. Variabelen: naam, code', E'Je verificatiecode – Nachtdraken', E'# Je verificatiecode\n\nHoi {{naam}},\n\nGebruik deze code om de wijziging aan je account te bevestigen:\n\n**{{code}}**\n\nDeel deze code met niemand. Medewerkers van Nachtdraken vragen er nooit om.', true, false, '{}'),
('auth_password_changed', E'Wachtwoord gewijzigd', E'Melding nadat het wachtwoord is gewijzigd (als beveiligingsmeldingen in Supabase aanstaan). Variabelen: naam', E'Je wachtwoord is gewijzigd – Nachtdraken', E'# Je wachtwoord is gewijzigd\n\nHoi {{naam}},\n\nHet wachtwoord van je Nachtdraken-account is zojuist gewijzigd.\n\nWas jij dit niet? Stel dan meteen een nieuw wachtwoord in via "Wachtwoord vergeten" en neem contact met ons op.', true, false, '{}'),
('auth_email_changed', E'E-mailadres gewijzigd', E'Melding aan het oude adres nadat het e-mailadres is gewijzigd. Variabelen: naam, nieuw_email', E'Je e-mailadres is gewijzigd – Nachtdraken', E'# Je e-mailadres is gewijzigd\n\nHoi {{naam}},\n\nJe Nachtdraken-account gebruikt vanaf nu het e-mailadres **{{nieuw_email}}**.\n\nWas jij dit niet? Neem dan zo snel mogelijk contact met ons op.', true, false, '{}'),
('auth_security_notice', E'Beveiligingsmelding', E'Overige meldingen van Supabase Auth (gekoppelde inlogmethode, tweestapsverificatie). Variabelen: naam, melding', E'Beveiligingsmelding voor je account – Nachtdraken', E'# Beveiligingsmelding\n\nHoi {{naam}},\n\n{{melding}}\n\nWas jij dit niet? Neem dan contact met ons op en verander voor de zekerheid je wachtwoord.', true, false, '{}'),
('order_preparing', E'Bestelling wordt klaargemaakt', E'Als de status naar "Wordt klaargemaakt" gaat. Variabelen: naam, bestelnummer, bezorgmoment, volg_url', E'We zijn met je bestelling bezig!', E'# Je bestelling wordt klaargemaakt.\n\nHoi {{naam}},\n\nWe zijn begonnen met je bestelling **{{bestelnummer}}**. We pakken je producten nu bij elkaar en zorgen dat alles koud en vers de deur uit gaat.\n\n{{bezorgmoment}}\n\n[[Volg je bestelling|{{volg_url}}]]\n\nTeam Nachtdraken', true, false, '{}'),
('order_out_for_delivery', E'Bestelling onderweg', E'Als de status naar "Onderweg" gaat. Variabelen: naam, bestelnummer, adres, bezorgmoment, id_melding, volg_url', E'Je bestelling is onderweg!', E'# Bijna bij je!\n\nHoi {{naam}},\n\nJe bestelling **{{bestelnummer}}** is onderweg naar **{{adres}}**.\n\n{{bezorgmoment}}\n\nHoud je telefoon bij de hand: als de bezorger je niet kan vinden, bellen we even.\n\n{{id_melding}}\n\n[[Volg je bestelling|{{volg_url}}]]\n\nTeam Nachtdraken', true, false, '{}'),
('order_cancelled', E'Bestelling geannuleerd', E'Als een bestelling wordt geannuleerd. Variabelen: naam, bestelnummer, reden, terugbetaling, volg_url', E'Je bestelling is geannuleerd', E'# Bestelling geannuleerd\n\nHoi {{naam}},\n\nJe bestelling **{{bestelnummer}}** is geannuleerd.\n\n{{reden}}\n\n{{terugbetaling}}\n\nVragen? Antwoord gewoon op deze e-mail, dan helpen we je verder.\n\nTeam Nachtdraken', true, false, '{}'),
('refund_processed', E'Terugbetaling verwerkt', E'Pas als de betaalprovider de terugbetaling heeft bevestigd. Variabelen: naam, bestelnummer, bedrag, betaalinfo', E'Je terugbetaling is verwerkt', E'# Terugbetaling verwerkt\n\nHoi {{naam}},\n\nWe hebben **{{bedrag}}** teruggestort voor bestelling **{{bestelnummer}}**.\n\n{{betaalinfo}}\n\nHet bedrag staat meestal binnen 1 tot 3 werkdagen weer op je rekening; dat hangt af van je bank.\n\nTeam Nachtdraken', true, false, '{}')
on conflict (key) do nothing;

-- Restyled defaults. Only replaced when the template still has its original text, so edits made in the
-- beheerpaneel are never overwritten.
update public.email_templates set subject = E'We hebben je bestelling ontvangen! – Nachtdraken', description = E'Na de door de betaalprovider bevestigde betaling (een bestelling is pas definitief als hij betaald is). Variabelen: naam, bestelnummer, bestelinfo, producten_tabel, id_melding, volg_url', body = E'# Je bestelling is binnen!\n\nHoi {{naam}},\n\nBedankt voor je bestelling bij Nachtdraken. We hebben alles goed ontvangen en gaan er meteen mee aan de slag.\n\n{{bestelinfo}}\n\n{{producten_tabel}}\n\n{{id_melding}}\n\n[[Volg je bestelling|{{volg_url}}]]\n\nTot zo!\nTeam Nachtdraken', enabled = true, updated_at = now()
 where key = 'order_confirmation' and body = E'Hoi {{naam}},\n\nBedankt voor je bestelling bij Nachtdraken! We gaan er meteen mee aan de slag.\n\n**Bestelnummer:** {{bestelnummer}}\n**Bezorgadres:** {{adres}}\n**Verwachte bezorging:** rond {{verwachte_tijd}}\n\n{{producten_tabel}}\n\n{{id_melding}}\n\n[[Volg je bestelling|{{volg_url}}]]\n\nTot zo!\nTeam Nachtdraken';
update public.email_templates set subject = E'Je betaling is ontvangen!', description = E'Alleen na een betaling die de betaalprovider zelf heeft bevestigd (nooit op basis van de browser). Variabelen: naam, bestelnummer, totaal, betaalinfo', body = E'# Betaling gelukt\n\nHoi {{naam}},\n\nJe betaling voor bestelling **{{bestelnummer}}** is gelukt. Bedankt!\n\n{{betaalinfo}}\n\nBewaar deze e-mail als betaalbewijs.\n\nTeam Nachtdraken', enabled = true, updated_at = now()
 where key = 'payment_confirmation' and body = E'Hoi {{naam}},\n\nWe hebben je betaling van **{{totaal}}** voor bestelling {{bestelnummer}} goed ontvangen.\n\nDit bericht dient als betaalbewijs.\n\nTeam Nachtdraken';
update public.email_templates set subject = E'Je bestelling is bezorgd!', description = E'Als de bestelling is bezorgd. Variabelen: naam, bestelnummer, volg_url, winkel_url', body = E'# Geniet ervan!\n\nHoi {{naam}},\n\nJe bestelling **{{bestelnummer}}** is bezorgd. Bedankt dat je bij Nachtdraken hebt besteld!\n\nKlopt er iets niet? Laat het ons binnen 24 uur weten door op deze e-mail te antwoorden, dan lossen we het op.\n\n[[Nog iets nodig? Bestel opnieuw|{{winkel_url}}]]\n\nTeam Nachtdraken', enabled = true, updated_at = now()
 where key = 'delivery_confirmation' and body = E'Hoi {{naam}},\n\nJe bestelling **{{bestelnummer}}** is bezorgd. Eet smakelijk en geniet ervan!\n\nKlopt er iets niet? Laat het ons binnen 24 uur weten via onze klantenservice, dan lossen we het op.\n\n[[Bekijk je bestelling|{{volg_url}}]]\n\nTeam Nachtdraken';
update public.email_templates set subject = E'Welkom bij Nachtdraken!', description = E'Eén keer, nadat de klant het e-mailadres heeft bevestigd. Variabelen: naam, welkomst_zin, beloning_zin, winkel_url', body = E'# Welkom bij Nachtdraken!\n\nHoi {{naam}},\n\nJe e-mailadres is bevestigd en je account staat klaar. Fijn dat je erbij bent!\n\nNachtdraken is de nachtwinkel die naar jou komt: snacks, drinken, ijs en boodschappen, tot diep in de nacht snel aan je deur.\n\n## Zo werkt sparen\n\nBij elke bestelling spaar je punten; bij elk product zie je hoeveel. Je punten wissel je bij het afrekenen in voor korting{{beloning_zin}}.\n\n{{welkomst_zin}}\n\n[[Begin met shoppen|{{winkel_url}}]]\n\nTot snel!\nTeam Nachtdraken', enabled = true, updated_at = now()
 where key = 'welcome' and body = E'Hoi {{naam}},\n\nWelkom bij Nachtdraken — de nachtwinkel die naar jóu komt.\n\nAls welkomstcadeau staan er alvast **{{punten}} spaarpunten** op je account. Je spaart bij elke bestelling verder en wisselt je punten in voor korting.\n\n[[Begin met shoppen|{{winkel_url}}]]';
-- Out for delivery and cancelled now have their own templates; the generic status mail stays available for
-- "Klaar voor bezorging" (off unless chosen in config.statuses).
update public.email_templates set config = '{"statuses":[]}', description = 'Algemene statusmail voor statussen zonder eigen sjabloon ("Klaar voor bezorging"). Zet in config.statuses bijvoorbeeld ["ready"] om hem te gebruiken. Variabelen: naam, bestelnummer, status, volg_url, extra'
 where key = 'order_status' and config = '{"statuses":["out_for_delivery","cancelled"]}';
