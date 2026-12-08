# NACHTDRAKEN — Testing report (Supabase backend)

Date: 8 December 2026. Everything below was run on a development machine **without a real Supabase project**: no project, keys or credentials were available, and none were invented. Section 4 lists exactly what that means and what still has to be checked on the real project.

## 1. Summary

| Check | Result |
|---|---|
| Edge Functions type-check (`npm run typecheck:functions`, 40 files, strict) | ✅ passes |
| Website type-check (`tsc -b` in `web/`) | ✅ passes |
| Automated end-to-end suite (`npm run test:supabase`) | ✅ **19 / 19 tests pass** (about 2 s) |
| Browser QA, real frontend against the local stack | ✅ customer and admin flows work; 3 bugs found and fixed (§3) |
| Vercel install and build from a clean copy (`npm ci --workspace web --include-workspace-root` + build) | ✅ builds; server packages are not installed |
| Secrets in the browser bundle (`web/dist`) | ✅ none: only variable *names* in admin help texts |
| `supabase/cron.sql` (against stub `cron`/`net`/`vault` schemas) | ✅ creates 4 jobs; can be re-run; every job calls the right URL with `x-cron-secret` |
| `supabase/config.toml` | ✅ 27 sections, no duplicate keys, all 19 functions listed. Kept to the settings a production deploy uses. Not yet parsed by the real Supabase CLI (the CLI could not be downloaded here); the first GitHub deploy will show it. |
| Against a real Supabase project | ⏳ **not done**: needs your project (see §4) |

## 2. Automated end-to-end suite (`tests/supabase.e2e.test.mts`)

The suite resets a throw-away database (`nd_supabase`), applies the migrations in `supabase/migrations/` in order (each in its own transaction, as Supabase does; the schema migration twice to prove it can be re-run), and runs the **real Edge Function source files** and the **real RLS policies**. Each test below passed:

| # | Test | What it proves |
|---|---|---|
| 1 | anon: public RPCs return the catalogue | `get_public_config`, `get_home`, `list_products`, `get_product`, `search_suggest` work without login and return the seeded catalogue; `get_me` is null for visitors |
| 2 | anon: private tables and privileged functions are not reachable | 11 private tables (`orders`, `customers`, `payments`, `admin_users`, `email_logs`, …) are denied; `apply_points`, `award_order_points` and `my_points` cannot be executed; products of an inactive category are hidden even in direct table reads |
| 3 | sign-up needs e-mail confirmation | The trigger creates profile, customer and loyalty account. Welcome points are booked once, after confirmation. |
| 4 | a role in user metadata does not make anyone staff | Sign-up with `role: 'admin'` → still a customer; admin functions return 403 |
| 5 | **RLS: customers only see their own data** | Customer A reads `customers`, `addresses`, `loyalty_accounts`, `loyalty_transactions` and `profiles` directly (as PostgREST would) and gets only their own rows, never B's. Staff-only tables (`payments`, `email_logs`, `order_notes`, `audit_logs`, …) return nothing. A direct balance update and making yourself admin both fail. |
| 6 | guest checkout | Cart → delivery check (real PDOK address) → order → test payment → order page. The same `x-idempotency-key` gives the same order (no duplicate). The order page opens only with the access token or the right e-mail address; a wrong e-mail is refused. |
| 7 | points only after confirmed payment, exactly once | No points while awaiting payment. Points arrive after `paid`. A second webhook call or a manual `/award` adds nothing. |
| 8 | failed payment | No points; stock released |
| 9 | redeem | Balance check; one voucher; **two concurrent redemptions cannot overdraw**; cancel returns the points; insufficient points → 409 |
| 10 | voucher used, then the order is cancelled | Refund; earned **and** redeemed points reversed in the ledger |
| 11 | staff status flow | `new → preparing → ready → out_for_delivery → delivered`; no going back; ID check; internal notes are not visible to the customer; status e-mails queued |
| 12 | admin partial refund | Idempotent (the same key gives no second refund); points reversed pro rata; staff (non-admin) gets 403 |
| 13 | admin dashboard, catalogue CRUD, settings, audit log | Duplicates → 409; foreign-key conflicts → 409; every admin action in `audit_logs` |
| 14 | storage | Staff upload → public URL → product image → visible in the shop immediately. A customer upload is refused by RLS. HTML is refused, including inside multipart. Over 5 MB is refused. Foreign image URLs are refused. |
| 15 | support | Guest ticket → confirmation and staff alert e-mails; staff reply; an order is linked only when its e-mail matches |
| 16 | marketing | No consent → no e-mail. Unsubscribe without login (link and one-click POST). Campaign skips unsubscribed customers. The same campaign key does not send twice. |
| 17 | scheduled jobs | Without the cron secret → 401; with it → 200; staff may trigger by hand |
| 18 | account (GDPR) | Profile update; a wrong current password → 401; password change; data export contains only your own data; account deletion (needs the password) removes the login and anonymises the CRM record, marketing consent off |
| 19 | security | CORS allows only the allow-listed origins; error responses contain no stack traces; invalid JSON → 400 "Ongeldige invoer."; a tampered JWT → 401 |

Run it yourself:

```bash
npm run db:start            # local embedded Postgres on :5433 (leave running)
npm run test:supabase
```

## 3. Browser QA

The real React frontend was run against the local stack (`harness:dev` plus Vite on port 5175) and tested in a browser.

**Customer:**

- Home page with live data.
- Delivery check, which says "We bezorgen bij jou! Binnen ±25 min" for a real address.
- Add to cart; totals and points calculated by the server.
- Guest checkout → clearly labelled test payment page → paid → order page "Bedankt, …".
- Sign-up → "Bevestig je e-mailadres" screen → confirmation link → account with 25 welcome points and points history.
- Log out.
- Light and dark mode both work.

**Admin:**

- Log in as admin → dashboard with live figures. The banner correctly says payments are in **testmodus** and e-mails are **only logged**.
- Order → "Start klaarmaken" → status "In voorbereiding", toast "Status bijgewerkt".
- Product → photo upload: trimmed, converted to WebP and stored in the `product-images` bucket → save → the shop's product page shows the new photo immediately.

**Bugs found and fixed during QA:**

1. **Nested `<form>` at checkout.** The discount-code field was a form inside the checkout form, which is invalid HTML (React warned about it). Also, the "Verwijder" and reward buttons had no `type`, so inside the checkout form they could **submit the order**. Fixed in `components/CartSummary.tsx`: no inner form, `type="button"` on every button, and Enter in the code field only applies the code. Re-tested: Enter gives "Deze kortingscode bestaat niet…" and the page stays on checkout.
2. **Admin product page with an unknown ID showed a spinner forever.** It now shows an error with a retry button and a link back (`admin/Products.tsx`).
3. **Test harness Storage refused multipart uploads.** supabase-js sends `File`/`Blob` uploads as `multipart/form-data`. Real Supabase Storage accepts this; the harness did not. Fixed in the harness, and a multipart case was added to test 14.

## 4. What the local harness imitates, and what is still unverified

Downloading the Deno runtime, the PostgREST binary and the Supabase CLI images was not possible on this machine. `tests/harness/gateway.mts` therefore imitates the parts of Supabase that are not Postgres.

| Part | In the tests | Difference from real Supabase |
|---|---|---|
| Postgres schema, RLS, triggers, grants, ledger | **Real** (Postgres 19, local) | Supabase runs Postgres 17. The schema was checked for features newer than 17 and uses none. `auth.users`, `storage.objects`/`buckets` and the `anon`/`authenticated` roles are minimal stand-ins created by the harness. |
| PostgREST RPC | Imitated: `set local role` + `request.jwt.claims`, the same mechanism PostgREST uses | Real PostgREST features (filters, `Prefer` headers) are not used by the app |
| Supabase Auth (GoTrue) | Imitated: sign-up/confirm/login/refresh/recover/admin API with HS256 JWTs | Real Auth uses asymmetric signing keys, its own rate limits and e-mail sending (SMTP, step 6 of the setup) |
| Storage | Imitated: RLS-checked insert into `storage.objects`, bucket MIME and size limits | Real Storage also checks the file's content type in its own way; buckets and policies are the same SQL |
| Edge Functions | **Real source files**, run in Node (tsx) through Hono's `app.fetch`, with `Deno.env` provided by the harness | Not run in the Deno edge runtime. The code uses only Web-standard APIs plus `Deno.env`/`Deno.serve`, and type-checks against Deno globals, but the first deploy should be followed by the smoke checks below. |
| Mollie | Not called: the built-in test provider was used | Real Mollie calls (create payment, fetch status, refund) are **untested**. The code follows Mollie's v2 API; test with a `test_…` key. |
| Resend | Not called (status `logged`) | Real sending untested. Test with your verified domain. |
| pg_cron / pg_net / Vault | Stub schemas | Real scheduling untested. Check `cron.job_run_details` after setup. |
| PDOK address lookup | **Real** (live API) | — |

### To check on the real project (about 30 minutes, after `SUPABASE_SETUP.md`)

1. `supabase functions deploy` completes for all 19 functions.
2. `GET /functions/v1/create-order/availability` returns `provider: "mollie"`.
3. Sign up with a real e-mail address → the Dutch confirmation e-mail arrives through Resend SMTP → the link works.
4. Test order with the Mollie test key → Mollie test page → *paid* → status *Nieuw*, the confirmation e-mail arrives, and points are credited for a registered customer.
5. Admin: partial refund → visible in the Mollie dashboard → points reversed.
6. Run step 13 of `SUPABASE_SETUP.md`: RLS with two accounts, and the Security Advisor.
7. `select * from cron.job_run_details order by start_time desc limit 10;` shows successful runs.

I can run these checks with you as soon as there is a Supabase project to use.

## 5. Legacy tests

`server/test/*` tests the old Node/Hono backend (`server/`). That backend is no longer used by the website and is not deployed, so its tests are not part of this report.
