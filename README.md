# Nachtdraken

Online night shop with delivery for the Netherlands: storefront, customer accounts with a loyalty programme, CRM, email automations, delivery-area checks, an admin panel (`/beheer`) and customer support. The whole UI is in Dutch.

**Stack:** React 19 + TypeScript + Vite + Tailwind v4 · Node (Hono) API · PostgreSQL · Mollie · Resend · PDOK geocoding.

## Quick start (development)

```bash
npm install
npm run db:start                     # embedded PostgreSQL on :5433, keep this running
npm -w server run migrate && npm -w server run seed
npm -w server run create-admin -- you@example.com "a-long-password" "Your name"
npm -w server run dev                # API  → http://localhost:8787
npm -w web run dev                   # shop → http://localhost:5173  (admin: /beheer)
```

Without API keys, payments use a clearly labelled test page and emails are only logged in the admin panel. See `docs/04-deployment.md` to go live.

## Tests

```bash
npm test                                          # unit + points-ledger tests (needs the dev DB)
node server/test/e2e-api.mjs .dev-credentials     # full API scenario, 81 checks (needs a running API)
```

## Documents

- `docs/01-research.md` — market and competitor research, feature choices, design direction
- `docs/02-architecture.md` — architecture, flows, security, data model
- `docs/03-legal.md` — what the software enforces (alcohol, tobacco, GDPR, Omnibus) and the launch checklist
- `docs/04-deployment.md` — environment variables, going live, extension points (courier tracking, Stripe)

## Assumptions made

- **Location:** first launch is in Amsterdam (the starting point and zones can be changed in the admin panel).
- **Opening hours:** 18:00–04:00, and until 05:00 on Fri/Sat.
- **Alcohol:** off until a licence and a documented age-check procedure are in place. Tobacco is never sold online (illegal in NL).
- **Product catalogue:** 67 real branded products plus 4 bundles across Frisdrank, Energy drinks, Chips, Snacks, Snoep, Chocolade, IJs, Zuivel, Broodjes, Kant-en-klaar, Benodigdheden and Bier (`server/src/catalog.ts`). Prices are realistic night-shop prices; change them in the admin panel.
- **Product photos:** packshots from Open Food Facts / Open Beauty Facts / Open Products Facts (CC BY-SA 3.0). They are cut out, cropped and centred on a transparent 900×900 WebP so they work on both themes, and each one is credited on its product page and on `/beeldverantwoording`. For production, swap in official supplier packshots (see docs/03-legal.md).
- **Theme:** dark by default; visitors can switch to light (saved in localStorage, synced to the account when logged in). The admin panel has its own independent toggle.
- **Reviews and stats:** no fake reviews or numbers. Reviews come only from customers with an order, after moderation.
- **Points:** earned only after delivery and only by account holders. Guests see what they would earn.
