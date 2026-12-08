-- NACHTDRAKEN — scheduled jobs (pg_cron + pg_net), run ONCE in the SQL editor after the migrations have been applied.
--
-- Prerequisites (see SUPABASE_SETUP.md, step 10):
--   1. Dashboard → Database → Extensions: enable pg_cron and pg_net (or let the statements below do it).
--   2. Store two values in Vault (Dashboard → Project Settings → Vault, or the SQL below):
--        project_url  = https://<project-ref>.supabase.co
--        cron_secret  = the SAME value you gave the Edge Functions with `supabase secrets set CRON_SECRET=...`
--      Do NOT paste the secret into this file. Run the vault.create_secret calls by hand with your own value:
--        select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
--        select vault.create_secret('<your CRON_SECRET>', 'cron_secret');
--
-- Every job calls an Edge Function with the x-cron-secret header; the functions refuse calls without it.
-- Re-running this file is safe: existing jobs with the same name are replaced.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.nd_call_job(p_path text)
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_url text;
  v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'cron_secret';
  if v_url is null or v_secret is null then
    raise exception 'Vault secrets project_url and cron_secret are required (see supabase/cron.sql)';
  end if;
  return net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/' || p_path,
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
end;
$$;

-- Only the database owner (pg_cron runs as postgres) may call it; never the API roles.
revoke all on function public.nd_call_job(text) from public, anon, authenticated;

-- Remove earlier versions of these jobs (idempotent).
do $$
declare j text;
begin
  foreach j in array array['nd-send-emails', 'nd-expire-orders', 'nd-daily', 'nd-abandoned-cart'] loop
    if exists (select 1 from cron.job where jobname = j) then perform cron.unschedule(j); end if;
  end loop;
end $$;

-- Queued e-mails (order confirmations, status updates, campaigns in batches): every minute.
select cron.schedule('nd-send-emails',    '* * * * *',    $$select public.nd_call_job('scheduled-jobs?job=emails')$$);
-- Unpaid orders past their payment window: cancel, release stock and vouchers. Every 5 minutes.
select cron.schedule('nd-expire-orders',  '*/5 * * * *',  $$select public.nd_call_job('scheduled-jobs?job=expire')$$);
-- Reactivation + birthday e-mails, cleanup of old carts/tokens. Daily at 10:00 UTC.
select cron.schedule('nd-daily',          '0 10 * * *',   $$select public.nd_call_job('scheduled-jobs?job=daily')$$);
-- Abandoned-cart reminders (only for customers with marketing consent): every 30 minutes.
select cron.schedule('nd-abandoned-cart', '*/30 * * * *', $$select public.nd_call_job('abandoned-cart')$$);

-- Check: select jobname, schedule, active from cron.job;
-- Last runs: select * from cron.job_run_details order by start_time desc limit 20;
-- HTTP results: select id, status_code, content from net._http_response order by created desc limit 20;
