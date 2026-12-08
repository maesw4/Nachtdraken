# Nachtdraken — Market research & competitor analysis

_Research date: 8 December 2026. Internal document (English). Customer-facing copy is Dutch._

## 1. Market situation in the Netherlands

| Player | Model | Status NL (Dec 2026) | What to learn |
|---|---|---|---|
| **Flink** | Dark stores, ~15–20 min delivery, own riders | Only remaining quick-commerce operator in NL. Raised ~$100M (Prosus, March 2026), EBITDA-profitable, expanding in DE + NL | Ultra-clean product grid, one-tap "+" on cards, delivery ETA in header, sticky cart bar, deals rail |
| **Getir** | Dark stores, 10-min promise | **Left NL April 2024** (exited all markets except Turkey) | Big bold promo carousels; burned cash on discounts → unsustainable. Lesson: discount through loyalty, not blanket price cuts |
| **Gorillas** | Dark stores | Acquired by Getir 2022, gone from NL | Strong brand voice + playful tone, but no retention engine |
| **Picnic** | Scheduled grocery delivery, electric vans | Strong in NL | Free delivery above a minimum, reliable time windows, extremely simple app; "recipes" and reorder lists |
| **Uber Eats / Thuisbezorgd** | Marketplaces, incl. night shops & liquor stores | Active | Location-first entry ("Bezorgadres?"), ETA + fee on every store card, reviews, live order status |
| **DoorDash / DashMart** | Marketplace + own convenience stores (US) | Not in NL (owns Wolt, which operates in NL) | DashPass: subscription = free delivery → frequency |
| **Gopuff** (US) | Own micro-fulfilment, 24/7-ish | Not in EU | FAM membership ($0 delivery, member-only deals), FAM20 20-min promise, "Order again" rail, scheduled orders |
| **Local avondwinkels / nachtwinkels** | Independent shops, some deliver via own scooter or platforms | Many in Amsterdam, Rotterdam, Den Haag | Their weakness: no own webshop, high marketplace commission, no loyalty, poor UX. **This is Nachtdraken's gap.** |

Context: Amsterdam (2022) froze new dark stores in residential areas; Rotterdam followed. A night shop with a real shopfront + delivery from that shop is the regulatory-safe model.

## 2. UX patterns by area

### Homepage & navigation
- **Location first** (Uber Eats, Thuisbezorgd, Flink): the first question is "where do we deliver?". Shown as a postcode field in the hero, then remembered.
- **Header with ETA + open/closed status** (Flink): "Bezorging in ±25 min · Open tot 04:00".
- **Category pills/tiles** directly under hero, horizontally scrollable on mobile (Flink, Getir).
- Navigation is shallow: Home · Winkel · Aanbiedingen · Spaarpunten · Hulp. Account and cart as icons.

### Product presentation
- Square product image on light grey/neutral tile, price bottom-left, round **"+"** button bottom-right that morphs into a quantity stepper (Flink, Getir, Gopuff). This is the single most important conversion element: zero page loads to add.
- Discount badge top-left (−20%), struck-through original price.
- Unit info ("330 ml", "€ 3,03/l") under the name. In NL the unit price is legally required for many goods (Prijsaanduidingsbesluit).
- Statiegeld (deposit) shown separately ("+ € 0,15 statiegeld") — Dutch shoppers expect this; most quick-commerce apps show it.

### Search
- Search field always visible on mobile; instant suggestions after 1–2 characters, including category hits and "popular searches" when empty (Flink, Gopuff).

### Cart & checkout
- **Sticky bottom cart bar** on mobile with total and "Bekijk mandje" (Flink, Uber Eats).
- **Progress-to-threshold** bar: "Nog € 4,20 tot gratis bezorging" (Picnic, Gopuff) — strongest basket-size lever.
- Checkout on **one page**, guest allowed, address autocomplete from postcode + huisnummer (every Dutch webshop does this; customers find it annoying to type the street).
- iDEAL first in payment options (≈70% of Dutch online payments).
- Order button text must make the payment obligation explicit ("Bestellen en betalen") — Dutch/EU consumer-law requirement.

### Retention
- "Opnieuw bestellen" (reorder) rail for known customers (Gopuff, Picnic, Flink).
- Subscription free delivery (Gopuff FAM, DashPass). **We use points-based loyalty instead** — no recurring billing complexity, fits the brief.
- Promo codes for first order and reactivation; push/email for abandoned carts.
- Order-status updates by email (+ tracking page). Live rider maps only where real GPS exists — we will not fake it.

### Design language observed
- Flink: white + pink accent, heavy rounded sans, big photography on white.
- Getir: purple + yellow, very high contrast, playful.
- Gopuff: blue, utilitarian.
- Uber Eats: black/white/green, editorial, very strong typography.
- Common: 12–20 px radius cards, 1 accent colour, lots of white, product photography is the hero, minimal gradients.

## 3. Best features to combine

1. Location check in the hero (Uber Eats) + remembered zone & ETA in header (Flink).
2. "+" → stepper on every product card (Flink/Getir).
3. Free-delivery progress bar in cart (Picnic/Gopuff).
4. Reorder rail and "Vaak besteld" for logged-in customers (Gopuff).
5. Points visible on every product ("+10 punten") — nobody in the NL market does this; it makes the loyalty program tangible at the moment of choice. **Differentiator.**
6. One-page guest checkout with postcode autocomplete, iDEAL first (Dutch best practice).
7. Bundles ("Filmavond", "Borrelpakket") as single SKUs with a bundle price (Getir's combo deals done sustainably).
8. Honest status tracking page per order (Uber Eats status steps) without pretend GPS.
9. Night-native positioning: "Open als de rest dicht is" — explicit opening hours, "nu open / gaat open om" logic everywhere.

## 4. Opportunities to outperform

- **Own webshop instead of marketplace**: no 15–30% commission → can fund loyalty points.
- **Points on product cards + reward redemption inside checkout** (no competitor in NL does both).
- **Transparent pricing**: statiegeld, delivery fee, minimum order visible before checkout.
- **Legal-by-design alcohol flow** (age check at order + ID check at the door recorded per order) — Flink and marketplaces have been criticised; NVWA found 53% non-compliance in distance alcohol sales.
- **Local brand + night niche**: the remaining quick-commerce player (Flink) is not night-focused.

## 5. Recommended website structure

Customer site (Dutch):
- `/` Home — hero with postcode check, deals, categories, bestsellers, bundles, new, vaak besteld, how it works, spaarpunten, waarom wij, reviews, FAQ, contact
- `/winkel` Shop — categories, live search, filters (categorie, aanbieding, op voorraad, 18+, prijs), sort
- `/winkel/:categorie` — category view
- `/product/:slug` — product detail
- `/aanbiedingen` — deals & bundles
- `/mandje` — cart
- `/afrekenen` — checkout (guest or account)
- `/bestelling/:nummer` — confirmation + status tracking (token-protected for guests)
- `/spaarpunten` — loyalty explanation
- `/account` (+ `/bestellingen`, `/punten`, `/adressen`, `/gegevens`) — customer dashboard
- `/inloggen`, `/registreren`, `/wachtwoord-vergeten`
- `/hulp` — FAQ + contact form + order support, WhatsApp/telefoon
- `/bezorging` — area, fees, times
- `/privacy`, `/voorwaarden`, `/cookies`, `/alcohol` (legal pages)
- `/uitschrijven` — unsubscribe

Beheerpaneel (`/beheer`, separate layout + role check): Dashboard · Bestellingen · Producten · Categorieën · Klanten (CRM) · Promoties (codes, bundels) · Spaarpunten · E-mails · Bezorging · Klantenservice · Instellingen · Medewerkers.

## 6. Design direction — "Nachtdraken"

- **Personality**: night-native, fast, warm, a little cheeky. A dragon that guards the night shop: the brand mark is a small stylised dragon head / flame.
- **Colour**: `nacht` deep ink navy `#12122B` (header, footer, hero), `vuur` ember orange `#FF5A1F` (primary CTA, "+" buttons), `maan` warm off-white `#F7F5F0` (page background), `gloed` soft yellow `#FFD84D` (deals/badges), neutral greys for tiles. Single accent, no gradient soup.
- **Type**: Bricolage Grotesque (display — playful, condensed weights for headlines) + Inter (UI/body). Self-hosted via @fontsource — **no Google Fonts CDN** (a German court ruled remote Google Fonts loading a GDPR violation; self-hosting avoids the issue).
- **Layout**: mobile-first, 2-col product grid on phones, 4–6 on desktop. 16 px radius cards, image on neutral tile. Sticky bottom cart bar on mobile.
- **Motion**: only functional — "+" morph, cart badge bump, drawer slide. Respect `prefers-reduced-motion`.

## 7. Legal & operational findings (NL) — see 03-legal.md for detail

- **Tobacco & e-cigarettes: online sale is prohibited in NL since 1 July 2023** (related products since 1 Jan 2024). Nachtdraken must **not** sell tobacco, e-cigs or vapes online. The platform blocks a product category flagged `tobacco` from being sold.
- **Alcohol**: allowed only with the correct licence (slijtvergunning for >15% ABV; ≤15% via a levensmiddelenbedrijf/registration), a documented **geborgde werkwijze**, age check **at purchase and at delivery** (valid ID), and the customer must be told during ordering that ID is checked at the door. A pending Alcoholwet amendment (expected 2027) makes delivery companies liable too. A checkbox is not age verification.
- **Opening hours**: night opening needs municipal permission (Winkeltijdenwet / local APV — ontheffing).
- **GDPR/AVG**, cookie consent (Telecommunicatiewet 11.7a), consumer law (14-day withdrawal doesn't apply to perishables), Omnibus "van-prijs" rule (strike-through price must be the lowest of last 30 days), soft opt-in for marketing.

Sources: Ondernemersplein (leeftijdscontrole alcohol verkopen op afstand; bezorgdiensten moeten leeftijd controleren), Rijksoverheid (roken ontmoedigen; nieuws 9-1-2026 boete bezorgdienst), Staatscourant 2026-2335, iamexpat/DutchNews (Getir exit 2024), TechCrunch/Tech.eu (Flink funding), NOS (darkstores Amsterdam), NH Nieuws (avondwinkels gaan bezorgen), Mollie docs (create payment, webhooks), PDOK Locatieserver API wiki, BusinessWire (Gopuff FAM20).
