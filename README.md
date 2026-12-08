# Nachtdraken

Online night shop with delivery for the Netherlands: storefront, customer accounts with a loyalty programme, CRM, email automations, delivery-area checks, an admin panel (`/beheer`) and customer support. The whole UI is in Dutch.

**Stack:** React 19 + TypeScript + Vite + Tailwind v4 (hosted on Vercel) · **Supabase** (Postgres + RLS, Auth, Storage, Edge Functions) · Mollie · Resend · PDOK geocoding.

## Documents

| File | What it covers |
|---|---|
| `BACKEND_ARCHITECTURE.md` | How the Supabase backend works: data model, RLS, loyalty ledger, Edge Functions, duplicate protection, e-mail |
| `SUPABASE_SETUP.md` | 13 steps from an empty Supabase project to a working backend, including the first admin |
| `VERCEL_DEPLOYMENT.md` | Deploying the website and exactly where each environment variable belongs |
| `TESTING_REPORT.md` | What was tested and how, and what still has to be checked on the real project |
| `docs/01-research.md` | Market and competitor research, feature choices, design direction |
| `docs/03-legal.md` | What the software enforces (alcohol, tobacco, GDPR, Omnibus) and the launch checklist |

## Repository layout

```
web/                      the website (React). Talks to Supabase only; see web/src/lib/api.ts
supabase/migrations/      1: all tables, triggers, RLS policies, read functions, Storage buckets
                          2: starting catalogue, zones, rewards, FAQ, e-mail templates
                          (applied by the Supabase GitHub integration on push to main)
supabase/functions/       19 Edge Functions + _shared/ (Deno, Hono, zod, postgres.js)
supabase/cron.sql         pg_cron jobs (e-mail queue, unpaid orders, daily, abandoned carts)
supabase/templates/       Dutch Supabase Auth e-mails
supabase/config.toml      Supabase CLI config (functions, local Auth settings)
tests/                    end-to-end suite + local test harness (never deployed)
server/                   LEGACY Node/Hono backend from before the move to Supabase; not deployed
```

## Develop and test locally

```bash
npm install
npm run db:start            # local embedded PostgreSQL on :5433 (keep it running)
npm run test:supabase       # 19 end-to-end tests: real schema, RLS and Edge Function code
npm run typecheck:functions
npm run harness:dev         # local stand-in for Supabase on :54399 (fresh DB + seed + test admin)
```

To work against the harness, put `VITE_SUPABASE_URL=http://localhost:54399` plus the harness's public key (printed by `npx tsx -e "import('./tests/harness/gateway.mts').then(m=>console.log(m.ANON_KEY))"`) in `web/.env.local`, then run `npm -w web run dev`. Against a real Supabase project, use that project's URL and publishable key. Without a Mollie key and with `ALLOW_TEST_PAYMENTS=true`, payments use a clearly labelled test page. Without a Resend key, e-mails are only logged, and the admin panel says so.

## Assumptions made

- **Location:** first launch is in Amsterdam (the starting point and zones can be changed in the admin panel).
- **Opening hours:** 18:00–04:00, and until 05:00 on Fri/Sat.
- **Alcohol:** off until a licence and a documented age-check procedure are in place. Tobacco is never sold online (illegal in NL).
- **Product catalogue:** 67 real branded products plus 4 bundles across Frisdrank, Energy drinks, Chips, Snacks, Snoep, Chocolade, IJs, Zuivel, Broodjes, Kant-en-klaar, Benodigdheden and Bier (`server/src/catalog.ts`). Prices are realistic night-shop prices; change them in the admin panel.
- **Product photos:** packshots from Open Food Facts / Open Beauty Facts / Open Products Facts (CC BY-SA 3.0). They are cut out, cropped and centred on a transparent 900×900 WebP so they work on both themes, and each one is credited on its product page and on `/beeldverantwoording`. For production, swap in official supplier packshots (see docs/03-legal.md).
- **Theme:** dark by default; visitors can switch to light (saved in localStorage, synced to the account when logged in). The admin panel has its own independent toggle.
- **Reviews and stats:** no fake reviews or numbers. Reviews come only from customers with an order, after moderation.
- **Points:** earned only by account holders, once the payment is confirmed. The admin panel can switch this to "after delivery". Guests see what they would earn.
