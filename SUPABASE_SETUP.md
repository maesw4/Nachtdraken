# NACHTDRAKEN — Supabase setup

From an empty Supabase project to a working backend. Follow the steps in order. Commands run from the repository root (the `nachtdraken` folder) unless stated otherwise. With the Supabase GitHub integration (step 3), you only need the CLI for setting secrets (step 8); the Dashboard can do that too.

> **Credentials you provide yourself.** Nothing in this repository contains real keys. You will need:
> - a Supabase project (URL, publishable key, database password),
> - a Mollie account (API key),
> - a Resend account with a verified sending domain (API key),
> - the public URL of the website,
> - a random cron secret you generate yourself.
>
> Where each value belongs is listed in step 8 and in `VERCEL_DEPLOYMENT.md`.

---

## 1. Create the project

1. Go to https://supabase.com/dashboard and choose **New project**.
2. Region: **Central EU (Frankfurt)** (`eu-central-1`). It is close to the Netherlands and keeps the data in the EU, which helps with GDPR.
3. Choose a strong database password and store it in your password manager. You need it in step 2.
4. Note the **project ref**: the part of the project URL between `https://` and `.supabase.co`.

## 2. Install the CLI and link the project

```bash
npm install -g supabase            # or: brew install supabase/tap/supabase
supabase --version                 # v2.x
supabase login                     # opens the browser
supabase link --project-ref <project-ref>
```

`supabase link` asks for the database password from step 1. Linking writes only to `supabase/.temp/`, which is git-ignored.

## 3. Let GitHub create the database (Supabase GitHub integration)

The database is defined by two **migrations** in `supabase/migrations/`:

| File | What it does |
|---|---|
| `20261208120000_initial_schema.sql` | All tables, triggers, functions, RLS policies, Storage buckets and default settings |
| `20261208120100_starter_catalogue.sql` | 67 real products and 4 bundles in 13 categories, delivery zones, loyalty rewards, FAQ, e-mail templates |

With the GitHub integration, Supabase applies every **new** migration when you push to the production branch. It remembers which migrations it applied, so each one runs only once.

1. Dashboard → **Project Settings → Integrations → GitHub**. Check:
   - the repository is `maesw4/Nachtdraken`,
   - **Supabase directory** (working directory) is `.`, because the `supabase/` folder is at the root of the repository,
   - **Production branch** is `main`,
   - **Deploy to production** is **on**.
2. Push to `main`. On every push Supabase then:
   - applies new migrations,
   - deploys the Edge Functions listed in `supabase/config.toml` (step 9).

   Supabase does **not** apply the Auth settings, seed files or secrets from the repository to production. Those are steps 5, 6, 8 and 10.
3. Follow the deploy in Dashboard → **Project Settings → Integrations → GitHub** (deployment history), or in the commit's checks on GitHub.
4. Check it worked, in the SQL Editor:

   ```sql
   select version, name from supabase_migrations.schema_migrations order by version;   -- the 2 migrations
   select count(*) from public.products;                                                 -- 71
   select id, public, file_size_limit from storage.buckets;  -- product-images, category-images, promotions, site-assets
   ```

**Do not also paste the migrations into the SQL Editor.** Supabase would not know they were applied and would run them again on the next push. The schema survives that, but the starter catalogue would reset the prices of the starter products.

**Changing the database later:** never edit a migration that has already been applied. Create a new one, test it with `npm run test:supabase`, then push:

```bash
supabase migration new describe_the_change    # creates supabase/migrations/<timestamp>_describe_the_change.sql
```

## 4. Product photos

The starter products use photos that the website itself serves (`/catalog/…`, deployed with Vercel). Photos you upload later in the admin panel go to Supabase Storage. Prices are starting points: change them in the admin panel.

## 5. Configure Auth

Dashboard → **Authentication**:

1. **URL Configuration**
   - Site URL: your production URL, e.g. `https://www.jouwdomein.nl`.
   - Redirect URLs: `https://www.jouwdomein.nl/**`. Add `http://localhost:5173/**` for local development. If you want sign-in to work on Vercel preview deployments, also add `https://<vercel-project>-*.vercel.app/**`.
2. **Sign In / Providers → Email**
   - Enable *Email provider*.
   - Turn **Confirm email** on.
   - Turn *Secure email change* on.
   - Set the minimum password length to **8**.
3. **Emails → Templates**: for each template below, set the subject and paste the HTML from `supabase/templates/`.

   | Template | Subject | File |
   |---|---|---|
   | Confirm signup | Bevestig je e-mailadres bij Nachtdraken | `confirmation.html` |
   | Reset password | Nieuw wachtwoord instellen voor Nachtdraken | `recovery.html` |
   | Change email address | Bevestig je nieuwe e-mailadres bij Nachtdraken | `email_change.html` |
   | Magic link | Je inloglink voor Nachtdraken | `magic_link.html` |

   The links point to `/account/verifieren` and `/wachtwoord-herstellen` on your site; the website verifies the token itself.

*Alternative:* `supabase/config.toml` contains the same settings. After changing `site_url` and `additional_redirect_urls` there to your production values, run `supabase config push`. The CLI shows the diff and asks before it changes anything.

## 6. Send Auth e-mails through Resend (custom SMTP)

Supabase's built-in mail server only sends to members of your Supabase team and is heavily rate limited, so **customers would not receive confirmation e-mails** without this step.

1. Resend → **Domains** → add your domain and add the DNS records it shows (SPF, DKIM). Wait until the domain shows *Verified*.
2. Resend → **API Keys** → create a key with *Sending access*.
3. Supabase → **Authentication → Emails → SMTP Settings** → enable custom SMTP:

   | Field | Value |
   |---|---|
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | your Resend API key |
   | Sender e-mail | an address on the verified domain, e.g. `account@jouwdomein.nl` |
   | Sender name | `Nachtdraken` |

4. Under **Rate Limits**, raise *emails per hour* to a sensible value, for example 100.

## 7. Check Storage

The buckets and their policies were created by the first migration. In Dashboard → **Storage** you should see four **public** buckets with size and type limits. Do not add extra policies: uploading, replacing and deleting are allowed only for staff (checked with `public.is_staff()`), and reading is public by URL.

## 8. Set the Edge Function secrets

Copy the example and fill it in. The copy `supabase/functions/.env` is git-ignored.

```bash
cp supabase/functions/.env.example supabase/functions/.env
openssl rand -hex 32      # use the output as CRON_SECRET (also needed in step 10)
```

| Secret | Value | Required |
|---|---|---|
| `SITE_URL` | `https://www.jouwdomein.nl` (no trailing slash) | yes |
| `ALLOWED_ORIGINS` | extra origins, comma separated, e.g. a Vercel preview URL | no |
| `MOLLIE_API_KEY` | `test_…` while testing, `live_…` in production (Mollie → Developers → API keys) | yes, for real payments |
| `ALLOW_TEST_PAYMENTS` | leave **empty** in production. `true` only on a staging project without a Mollie key. | no |
| `RESEND_API_KEY` | Resend API key (may be the same key as step 6) | yes, for e-mail |
| `EMAIL_FROM` | `Nachtdraken <bestellingen@jouwdomein.nl>` (verified domain) | yes |
| `EMAIL_REPLY_TO` | e.g. `klantenservice@jouwdomein.nl` | no |
| `CRON_SECRET` | the random string from `openssl rand -hex 32` | yes |

```bash
supabase secrets set --env-file supabase/functions/.env --project-ref <project-ref>
supabase secrets list --project-ref <project-ref>     # shows names and hashes, never the values
```

Without the CLI: Dashboard → **Edge Functions → Secrets** → add each name and value.

Do **not** set `SUPABASE_URL`, `SUPABASE_DB_URL`, `SUPABASE_ANON_KEY`/`SUPABASE_PUBLISHABLE_KEYS` or `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_SECRET_KEYS`. Supabase provides those to every function automatically. These secrets never go into Vercel or into `web/`.

## 9. Deploy the Edge Functions

**With the GitHub integration this happens automatically** on every push to `main`. The 19 functions are listed in `supabase/config.toml` with `verify_jwt = false` (each function checks auth and roles itself) and the shared `import_map.json`. Set the secrets (step 8) **before** relying on them: without `SITE_URL`, the functions refuse requests from your website (CORS).

To deploy by hand from your computer instead:

```bash
supabase functions deploy --project-ref <project-ref>               # all functions
supabase functions deploy create-order --project-ref <project-ref>  # one function
```

Quick check:

```bash
curl -s https://<project-ref>.supabase.co/functions/v1/create-order/availability \
  -H "apikey: <publishable-key>"
# → {"provider":"mollie","opening":{…}}
```

The provider is `"test"` only when there is no Mollie key **and** `ALLOW_TEST_PAYMENTS=true`. When it is `null`, checkout shows that online payment is unavailable.

## 10. Scheduled jobs (pg_cron)

1. Dashboard → **Database → Extensions** → enable **pg_cron** and **pg_net**.
2. Store the URL and the cron secret in **Vault**. In the SQL Editor, type your own values; don't save this query.

   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
   select vault.create_secret('<the CRON_SECRET from step 8>', 'cron_secret');
   ```

3. Run `supabase/cron.sql` in the SQL Editor.
4. Check:

   ```sql
   select jobname, schedule, active from cron.job;                       -- 4 jobs
   select status_code, content from net._http_response order by created desc limit 5;   -- 200 after a minute
   ```

   A `401` means the Vault `cron_secret` and the function secret `CRON_SECRET` differ.

## 11. Mollie

1. Create a Mollie account and complete the onboarding. You need a business account (KvK) for live payments.
2. In the Mollie dashboard, enable the payment methods you want: iDEAL, cards, Apple Pay, Bancontact.
3. Put the `test_…` key in `MOLLIE_API_KEY` (step 8) and place a test order. You do not need to configure a webhook URL in Mollie: every payment carries `https://<project-ref>.supabase.co/functions/v1/payment-webhook` itself.
4. When everything works, replace the key with `live_…`:

   ```bash
   supabase secrets set MOLLIE_API_KEY=live_xxx --project-ref <project-ref>
   ```

## 12. Create the first administrator

Admin rights live only in the `public.admin_users` table, never in a JWT or in anything the browser sends. The first admin must therefore be created by hand, by someone with database access.

1. Create the account through the website (**Account aanmaken**) and click the confirmation link in the e-mail.

   *Or:* Dashboard → **Authentication → Users → Add user → Create new user**, with *Auto Confirm User* ticked.

2. In the SQL Editor, replace the e-mail address:

   ```sql
   insert into public.admin_users (user_id, role, active)
   select id, 'admin', true from auth.users where email = lower('jij@jouwdomein.nl')
   on conflict (user_id) do update set role = 'admin', active = true;

   select u.email, a.role, a.active from public.admin_users a join auth.users u on u.id = a.user_id;
   ```

3. Log out and back in on the website. The header now shows **Beheerpaneel**, which opens `/beheer`.

Create further staff accounts in the admin panel under **Instellingen → Medewerkers & log**, as `staff` (orders and support) or `admin` (everything). The panel never removes or demotes the last active admin.

## 13. Final checks before going live

- [ ] Beheerpaneel → Instellingen → **Bedrijfsgegevens**: company name, address, KvK, BTW, e-mail address and phone number.
- [ ] Beheerpaneel → Instellingen → **Bezorging**: starting point set (*Vertrekpunt opzoeken via adres*); delivery zones and **Openingstijden** correct.
- [ ] The dashboard banner no longer says *testmodus* or *niet verzonden*. Both disappear when `MOLLIE_API_KEY` and `RESEND_API_KEY` are set.
- [ ] Test order with Mollie test mode: payment → order **Nieuw** → status e-mails arrive → points credited (for a registered customer).
- [ ] Refund test in the admin panel: points reversed, e-mail received.
- [ ] Customer A cannot see customer B's orders. Test with two accounts: `/account/bestellingen` shows only your own.
- [ ] Dashboard → **Advisors → Security Advisor** shows no errors for the `public` schema.
- [ ] Legal texts (`/voorwaarden`, `/privacy`, `/alcohol`) checked by a lawyer (see `docs/03-legal.md`).
- [ ] Alcohol: the ID check at the door is set up. An age checkbox alone is **not** sufficient age verification.
- [ ] `ALLOW_TEST_PAYMENTS` is **not** `true` in production.

Then deploy the website: see `VERCEL_DEPLOYMENT.md`.
