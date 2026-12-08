# 03 — Legal and compliance (Netherlands)

> **This is not legal advice.** The items below are what the platform already handles technically, plus a checklist of what a lawyer or adviser must confirm before launch. The legal pages in the shop (`/privacy`, `/cookies`, `/voorwaarden`, `/alcohol`) are complete Dutch drafts written for this setup, but they **must** be reviewed by a lawyer before launch (flagged at the top of `web/src/pages/Legal.tsx`).

## What the software enforces

| Topic | Implementation |
|---|---|
| **Tobacco and e-cigarettes** | Online sale has been banned in NL since 1 July 2023. Categories with the restriction `tobacco` are blocked server-side: never shown, never orderable. |
| **Alcohol** | Off by default (`settings.legal.alcoholSalesEnabled = false`). Turning it on requires a licence/registration number. 18+ products then demand a date of birth at checkout (an 18+ checkbox is not enough), and the driver must record an ID check before the order can be marked *delivered*. A refused check refunds the 18+ lines automatically. |
| **Price display** | All prices include VAT. Statiegeld (bottle deposit) is shown separately and added to the total. The strikethrough price shows the lowest price of the last 30 days (Omnibus; `price_history`), and the admin panel warns when it doesn't. Unit prices can be set per product. |
| **Order button** | Reads "Bestellen en betalen", which makes the payment obligation explicit (Art. 6:230v BW). |
| **Cookies** | Only functional cookies (session, cart). No tracking or analytics, so no consent banner is needed. Adding analytics later means adding a consent banner too. |
| **Marketing (GDPR / Telecommunicatiewet)** | Opt-in checkbox, unticked by default; source and timestamp are stored. Every marketing mail has an unsubscribe link. Staff can withdraw consent but never grant it. Abandoned-cart mail is only sent with consent. |
| **GDPR rights** | Customers can export their data (JSON) and delete their account. Deletion anonymises personal data and keeps orders, which the 7-year tax retention duty requires. |
| **Reviews** | Only from verified orders and only after moderation. No fake reviews are seeded. |
| **Product photos** | Starter photos come from Open Food Facts, Open Beauty Facts and Open Products Facts (CC BY-SA 3.0). The cut-outs are derivatives under the same licence. Attribution is shown on every product page and on `/beeldverantwoording` (see `server/seed-assets/products/CREDITS.md`). No images or screenshots from other web shops are used. The Flink site sits behind a bot check, so its photo style (square tiles, cut-out product, neutral background, generous padding) was followed from general conventions, not copied. |
| **Live tracking** | Not claimed. Only real statuses and an estimated time are shown. |

## Launch checklist (before going live)

1. **Company:** KvK registration and VAT number, entered in *Beheer → Instellingen* (shown in the footer and in emails).
2. **Opening hours:** check that night-time opening and delivery are allowed under the **Winkeltijdenwet** and the local **APV**. Many municipalities need an exemption (ontheffing) for opening after 22:00.
3. **Alcohol (only if you want it):**
   - A licence or registration under the **Alcoholwet** for remote sales.
   - A written **"geborgde werkwijze"** (documented procedure) for age checks at both purchase and delivery, plus driver training.
   - The age limit is 18.
   - Mind the rules on discounting alcohol (the ban on deep discounts, since 2021).
4. **Legal texts:** have a lawyer review and finish the privacy statement, terms and conditions (including the 14-day withdrawal right and its exceptions for perishable goods), cookie statement and alcohol policy.
5. **Processor agreements** (verwerkersovereenkomsten) with Mollie, Resend, the hosting provider and any delivery partner.
6. **Records of processing** (Art. 30 GDPR) and a data-breach procedure.
7. **Payment provider:** Mollie account fully verified (KYC), and the live API key set.
8. **Accessibility:** the European Accessibility Act has applied to new web shops since 28 June 2025. Run an accessibility audit before launch.
9. **Food safety:** registration with the NVWA if you store or handle chilled or frozen food.
10. **Product photos:** for production, replace the crowd-sourced photos with official packshots from suppliers or wholesalers (for example GS1 Data Source / your wholesaler's image bank), with permission to use them online. Record the source and licence in the product's photo fields. Brand names and packaging remain the manufacturers' property.
11. **Drivers:** employment status (employee, agency or self-employed), insurance, and the ID-check instructions.

## Items flagged for legal review in the code and UI

- `web/src/pages/Legal.tsx` (`/privacy`, `/cookies`, `/voorwaarden`, `/alcohol`): review notice at the top of the file.
- *Beheer → Instellingen → Alcohol*: requirements are listed in the UI.
- *Beheer → Instellingen → Openingstijden*: Winkeltijdenwet/APV note.
