# E-mail setup — Gmail (free) or Resend

All customer e-mail from Nachtdraken is sent by **Supabase Edge Functions**. The website itself (React, Vercel) never
sends e-mail and never sees a password or key. Two providers are supported; the backend picks one automatically:

| Provider | When it is used | Cost | Sender customers see | Delivery status (Afgeleverd / Gebounced) |
|---|---|---|---|---|
| **Gmail** (SMTP, app password) | `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` set | free, ±500 mails/day | `Nachtdraken <jouwadres@gmail.com>` | no (stays *Verstuurd*) |
| **Resend** (API) | `RESEND_API_KEY` set (wins over Gmail) | free up to 3,000/month | `info@jouwdomein.nl` (own domain needed) | yes, via webhook |
| none | neither set | — | nothing is sent; mails are only stored (*Alleen gelogd*) | — |

**Current choice: Gmail (free).** Part A below. Part B (Resend) is for later, when you have your own domain.

> **Status:** both routes are tested end-to-end **locally** against imitation servers (Gmail mode: 34 tests, Resend
> mode: 35 tests), and a real TLS connection to `smtp.gmail.com:465` was checked (Gmail answered, login refused on
> purpose). **Real delivery from Supabase has not been tested yet**: that needs your Gmail app password (step A6).

## Part A — Gmail (free)

Outlook/Hotmail cannot be used: Microsoft no longer allows sending with an app password for personal accounts
(only OAuth). Your Outlook address can still receive customer replies (`EMAIL_REPLY_TO`).

**A1. Gmail account.** Use a separate free Gmail address for the shop, e.g. `nachtdraken.bestellingen@gmail.com`
(create it at <https://accounts.google.com/signup>). Customers see this address as the sender.

**A2. Two-step verification** (required for app passwords): <https://myaccount.google.com/signinoptions/twosv> → turn on.

**A3. App password:** <https://myaccount.google.com/apppasswords> → name `Nachtdraken` → **Create**. Google shows a
16-letter password once. Do not paste it in chat or code: it only goes into Supabase (next step). Your normal Gmail
password is never used.

**A4. Supabase secrets.** Supabase → project → **Edge Functions → Secrets** → add:

| Name | Value |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | the Gmail address from A1 |
| `SMTP_PASSWORD` | the app password from A3 (without spaces) |
| `EMAIL_FROM` | `Nachtdraken <the Gmail address>` (must be the same address, Gmail rewrites anything else) |
| `EMAIL_REPLY_TO` | your Outlook address, so replies arrive there |
| `APP_URL` | `https://nachtdraken.vercel.app` |

Or in the terminal (you type the password yourself):

```bash
supabase secrets set SMTP_HOST=smtp.gmail.com SMTP_PORT=465 SMTP_USER=jouwadres@gmail.com SMTP_PASSWORD=xxxxxxxxxxxxxxxx EMAIL_FROM="Nachtdraken <jouwadres@gmail.com>" EMAIL_REPLY_TO=jouwadres@outlook.com APP_URL=https://nachtdraken.vercel.app --project-ref loscmhgslliihjrluunh
```

From then on order mails are sent. Account mails need A5.

**A5. Account mails (verification, password reset) through the same Gmail:** do step 7 below (Send Email Hook).
Skip step 8 (webhook): that exists only for Resend.

**A6. Test** with the checklist in step 9, using your own addresses. In E-mailbeheer the status becomes
**Verstuurd** (Gmail accepted it); Gmail does not report delivery afterwards. Bounces arrive as a mail in the Gmail
inbox (*Mail Delivery Subsystem*), so look there now and then.

**Limits and safeguards**
- Gmail allows about **500 mails per 24 hours**. Marketing campaigns use at most `SMTP_MARKETING_DAILY` (default 200)
  of that, so order and account mails always have room; the rest of a campaign waits for the next day.
- Above the Gmail limit, mails stay *In wachtrij* and are retried every 4 hours, never lost.
- A wrong app password shows as **Mislukt** with *"smtp.gmail.com weigert de inlog"*. Make a new app password.
- If Supabase cannot reach Gmail at all (*"Verbinding met smtp.gmail.com:465 mislukt"*), the free alternative is
  Brevo (API over HTTPS); tell your developer.

## Part B — Resend (own domain, later)


## 1. Create a Resend account

1. Go to <https://resend.com/signup> and sign up (use the business mailbox, e.g. `info@nachtdraken.nl` if you have it).
2. Confirm your own address via the mail Resend sends you.
3. The free plan (3,000 mails/month, 100 per day) is fine to start. Upgrade later in **Settings → Billing** if needed.

Until a domain is verified Resend can only send **to your own account address** from `onboarding@resend.dev`.
Customers will not receive anything until step 2–4 are done.

## 2. Add your domain

1. Resend → **Domains → Add domain**.
2. Name: your domain, e.g. `nachtdraken.nl`.
   Tip: a subdomain such as `mail.nachtdraken.nl` keeps the reputation of shop mail separate from your normal mailbox.
   Then the sender becomes e.g. `info@mail.nachtdraken.nl`.
3. Region: **EU (Ireland, eu-west-1)** — your customers and Supabase project are in Europe.

You need a domain you own. `nachtdraken.vercel.app` **cannot** be used as a sender: you do not control its DNS.

## 3. DNS records

Resend now shows a list of records. Add **exactly what Resend shows** (values are unique for your domain) at the
company where the domain's DNS is managed (TransIP, Versio, Cloudflare, Vimexx, …). It usually looks like this:

| Type | Name (host) | Value | Purpose |
|---|---|---|---|
| TXT | `resend._domainkey` | `p=MIGfMA0GCSq…` (long key) | **DKIM** — proves the mail is really from you |
| MX | `send` | `feedback-smtp.eu-west-1.amazonses.com`, priority 10 | **SPF / bounces** (Return-Path) |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` | **SPF** |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:info@nachtdraken.nl` | **DMARC** (recommended; add it yourself) |

Notes:
- Many DNS panels add the domain automatically: enter `send`, not `send.nachtdraken.nl`.
- Do **not** touch your existing MX records for the root domain (those receive your normal mail).
- If you already have a `_dmarc` record, keep it instead of adding a second one.
- After a few weeks without problems you can make DMARC stricter (`p=quarantine`).

## 4. Verify the domain

1. Resend → Domains → your domain → **Verify DNS records**.
2. Usually done within minutes; DNS can take up to 24–48 h. All records must show **Verified**.
3. Check from the terminal if you like (replace the domain):

```bash
dig +short TXT resend._domainkey.nachtdraken.nl
```

```bash
dig +short TXT send.nachtdraken.nl
```

```bash
dig +short TXT _dmarc.nachtdraken.nl
```

As long as the domain is not verified, Resend answers *403 domain not verified*. Nachtdraken then marks the mail as
**Mislukt** with the message *"Afzenderdomein niet geverifieerd in Resend"*. Orders keep working.

## 5. Create an API key

1. Resend → **API Keys → Create API key**.
2. Name: `nachtdraken-supabase`; Permission: **Sending access**; Domain: your verified domain.
3. Copy the key (`re_…`). Resend shows it only once. Do **not** paste it in chat, in code, in Vercel or in a
   `VITE_` variable. It goes only into Supabase secrets (next step).

## 6. Supabase secrets

Choose **one** of the two ways.

**a) Dashboard (easiest).** Supabase → project `loscmhgslliihjrluunh` → **Edge Functions → Secrets** → add:

| Name | Value |
|---|---|
| `RESEND_API_KEY` | the `re_…` key from step 5 |
| `EMAIL_FROM` | `Nachtdraken <info@nachtdraken.nl>` (address on the verified domain) |
| `EMAIL_REPLY_TO` | `info@nachtdraken.nl` (optional: where customer replies go) |
| `APP_URL` | `https://nachtdraken.vercel.app` (later your own domain) |
| `SEND_EMAIL_HOOK_SECRET` | from step 7 |
| `RESEND_WEBHOOK_SECRET` | from step 8 |

**b) Terminal.** Install the Supabase CLI once and link the project:

```bash
brew install supabase/tap/supabase
```

```bash
supabase login
```

```bash
supabase link --project-ref loscmhgslliihjrluunh
```

Then set the secrets (you type the values yourself in your own terminal):

```bash
supabase secrets set RESEND_API_KEY=re_xxx EMAIL_FROM="Nachtdraken <info@nachtdraken.nl>" EMAIL_REPLY_TO=info@nachtdraken.nl APP_URL=https://nachtdraken.vercel.app --project-ref loscmhgslliihjrluunh
```

```bash
supabase secrets list --project-ref loscmhgslliihjrluunh
```

Secrets take effect on the next function call; no redeploy needed.

## 7. Supabase Auth: send account mails through Gmail or Resend (Send Email Hook)

This keeps Supabase's own secure verification (its tokens, expiry and one-time use) and only replaces **who delivers**
the mail: our `auth-email` function renders the Nachtdraken template and sends it via Gmail or Resend.

1. Supabase → **Authentication → Hooks → Add hook → Send Email hook**.
2. Type: **HTTPS**. URL:
   `https://loscmhgslliihjrluunh.supabase.co/functions/v1/auth-email`
3. Click **Generate secret**, copy it (`v1,whsec_…`) and save it as `SEND_EMAIL_HOOK_SECRET` (step 6). Then **Create**.
4. **Authentication → Sign In / Providers → Email**: *Confirm email* **on** (already the case).
5. **Authentication → Rate Limits**: raise *Emails sent per hour* (default is very low) to e.g. `100`.
6. **Authentication → Email → Email OTP Expiration**: `3600` seconds (= 60 min, matches `AUTH_LINK_VALID_MINUTES`).
7. **Authentication → URL Configuration**: Site URL `https://nachtdraken.vercel.app`; Redirect URLs include
   `https://nachtdraken.vercel.app/**` (already set earlier).

Order matters: set `SEND_EMAIL_HOOK_SECRET` **before** enabling the hook, otherwise sign-ups get
*"Error sending confirmation email"*.

If Gmail/Resend is temporarily unreachable, the hook still answers *OK*: the mail is queued and sent by the worker within a
few minutes (the link stays valid). If the provider permanently refuses (invalid address, wrong password, domain not verified), the
sign-up shows an error instead of pretending a mail was sent.

*Alternative without the hook:* Supabase → Authentication → Emails → SMTP Settings with host `smtp.resend.com`,
port `465`, user `resend`, password = API key. That works, but those mails are not branded the same way and do not
appear in E-mailbeheer. The hook is recommended.

## 8. Resend webhook (delivery status)

1. Resend → **Webhooks → Add endpoint**.
2. URL: `https://loscmhgslliihjrluunh.supabase.co/functions/v1/resend-webhook`
3. Events: `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`,
   `email.failed`, `email.suppressed`.
4. Open the endpoint, copy the **Signing secret** (`whsec_…`) and save it as `RESEND_WEBHOOK_SECRET` (step 6).

Every webhook is signature-checked and processed only once (duplicates are ignored). A hard bounce or spam
complaint blocks further mail to that address, so we never keep sending to an invalid address.

## 9. Deploy and test

**Deploy.** Pushing to `main` on GitHub deploys everything (Supabase GitHub integration: migrations + functions;
Vercel: website). Manually, if ever needed:

```bash
supabase db push --project-ref loscmhgslliihjrluunh
```

```bash
supabase functions deploy --project-ref loscmhgslliihjrluunh
```

**Queue worker.** Retries and the welcome mail are sent by a cron job every minute. If you have not yet run
`supabase/cron.sql` (see SUPABASE_SETUP.md), do that once in Supabase → SQL Editor.

**Quick checks (should not return 404):**

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://loscmhgslliihjrluunh.supabase.co/functions/v1/auth-email
```

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://loscmhgslliihjrluunh.supabase.co/functions/v1/resend-webhook
```

Both should print `401` once the secrets are set (`500` / `503` while a secret is still missing): the endpoint exists
and refuses unsigned calls. `404` means the function is not deployed.

**Real test — only with your own addresses, never real customers.** Gmail's `+` trick gives unlimited test addresses
that all arrive in your own inbox (`walidsabihi15+nd1@gmail.com`, `+nd2`, …).

1. Beheer → E-mailbeheer → **Overzicht**: the yellow *Nog in te stellen* box should be gone.
2. E-mailbeheer → Sjablonen → any template → **Testmail naar mij** (goes to your admin address). Does it arrive,
   from the right sender, not in spam?
3. Register on the website with `walidsabihi15+nd1@gmail.com` → verification mail arrives → click the button →
   you are logged in → welcome mail arrives (within a minute).
4. Log out → *Wachtwoord vergeten* → reset mail → set a new password.
5. Place an order in **test mode** (Mollie `test_` key or the test payment page) → *bestelling ontvangen* +
   *betaling ontvangen*.
6. In Beheer change the order status: in behandeling → onderweg → bezorgd → one mail each.
7. Cancel a second test order with a reason → *geannuleerd* mail, and once the refund is confirmed *terugbetaling verwerkt*.
8. E-mailbeheer → Verzendlog: statuses go from **Verstuurd** to **Afgeleverd** (via the webhook).
9. Bounce test: place a test order with contact address `bounced@resend.dev` (Resend's test address that always
   bounces) → its mail gets status **Gebounced**.
10. Open a sent mail → **Opnieuw versturen** → a copy arrives; order status and points do not change.

Only after these steps can you say that delivery works in production.

## Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| Mails have status **Alleen gelogd** | `RESEND_API_KEY` not set | step 6 |
| **Mislukt**: *Afzenderdomein niet geverifieerd* | domain not verified, or `EMAIL_FROM` on a different domain | steps 3–4, check `EMAIL_FROM` |
| **Mislukt**: *Resend weigert de API-sleutel* | wrong / revoked key | new key, step 5–6 |
| Sign-up says it could not send the confirmation mail | hook secret wrong or missing, or Resend refused | step 7, check E-mailbeheer for the error |
| Verification link says *verlopen* | link older than 60 min or already used | *Stuur de bevestigingsmail opnieuw* on the website |
| Status stays **Verstuurd**, never **Afgeleverd** | webhook not configured or wrong secret | step 8 |
| Mails stay **In wachtrij** | cron worker not running | run `supabase/cron.sql` |
| Mails land in spam | DKIM/SPF/DMARC incomplete, new domain | all records verified, add DMARC, start with low volume |

## Design and templates

Templates live in the database (`email_templates`) so they can be edited in **E-mailbeheer → Sjablonen** without a
deploy: subject, text with `# kop`, `**vet**`, `[[Knop|{{link}}]]` and `{{variabelen}}`. Every mail is sent as
HTML (dark Nachtdraken design, logo, red button, mobile-friendly) **and** as plain text.

React Email is deliberately not used: it would need a build step for the Edge Functions and would make the texts
editable only by a developer. The shared layout in `supabase/functions/_shared/email.ts` gives the same result
(table-based HTML that works in Gmail, Outlook and Apple Mail).

## Security summary

- `RESEND_API_KEY`, `SEND_EMAIL_HOOK_SECRET` and `RESEND_WEBHOOK_SECRET` exist only as Supabase secrets.
- The browser cannot send mail and cannot read `email_logs` (only staff via the admin API).
- One-time links in account mails are kept only until the mail is sent, then wiped; E-mailbeheer shows a version
  with the link removed, and account mails cannot be resent from the admin (the customer requests a new one).
- Every business mail has a unique key (`dedupe_key`) and Resend gets an `Idempotency-Key`, so retries, double
  clicks and repeated webhooks never send a mail twice.
