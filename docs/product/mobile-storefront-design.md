# Mobile storefront (white-label ordering app): design proposal

Status: **approved to start, 2026-12-11** (owner): built now in parallel with Alomda's go-live, as long as it
delays nothing there. The open questions in §9 are postponed; the build keeps room for each answer. The owner's decisions so far are in
[07-decisions-log.md](../handover/07-decisions-log.md) (2026-12-11) and
[09-roadmap-backlog.md](../handover/09-roadmap-backlog.md) (stage B item 3).
**Later on 2026-12-11 the owner moved Alomda's wholesale version first** (café pilot after it); the phase-1 plan is
[storefront-phase1-plan.md](storefront-phase1-plan.md).

## 1. The product and the decisions taken

The product is a mobile ordering app ("a store on the phone") that we build and sell to restaurants, cafés and
companies. It sits on top of Ubaa ERP or any other back office. Owner decisions (2026-12-11):

| Decision | Choice |
|---|---|
| Whose name is on the app | **One app per client**, under the client's own name and brand. Nothing under our name for now. |
| Online payment | **Not now.** Cash on delivery or at pickup; on account for B2B. |
| First market after Alomda | **Restaurants and cafés.** The owner's café is the pilot. |
| Alomda | Its customers app (stage B item 3) is built as this product's first client, so nothing is built twice. |

## 2. Competitors (researched 2026-12-11)

| Product | What the client gets | Price | Time to publish | Notes |
|---|---|---|---|---|
| **Foodics Online** (Egypt / KSA) | Branded iOS + Android ordering app, web store with its own address, reorder and favourites, online payment | App creation sits in the higher bundles. The Egypt page lists the Advanced bundle at ~EGP 3,700–3,960 / month, billed annually; the app add-on price is unclear | "3–4 weeks" | The closest competitor for restaurants; tied to the Foodics POS |
| **Salla** store app (KSA) | iOS + Android app for a Salla store, updates included | SAR 550 / month or 5,500 / year, on top of the Salla plan (legacy FAQ, may be stale) | ~72 hours after the data is in | Commerce only, no restaurant features |
| **Zid** (KSA) | No first-party app; third-party builders (SplendApp "48 h", MobiLoud from $639 / month) | Third-party | 2 days and up | The app is a wrapper around the web store |
| **ChowNow** (US) | Branded apps in every plan; they build, submit and maintain them | ~$229 / month Launch tier (GetApp); the client pays Apple's $99 / year | Weeks | Proves the model: the restaurant owns the developer account, the vendor does the work |
| **Owner.com** (US) | Branded iOS / Android apps for restaurants | Not public | n/a | |
| **Odoo 18** self-order | QR menu, QR menu + ordering, kiosk, all **in the browser** inside the POS; not a native app | Part of Odoo POS | n/a | Shows table / QR ordering is expected in cafés |
| Egyptian single-restaurant apps (e.g. «مطعم طلبات مباشرة») | Branches with delivery zones, pickup or delivery, coupons, order tracking | n/a | n/a | Typical feature set; aggregators (Talabat, طاولة) are a different model |

What this tells us:
- The feature set a café expects: menu with options and add-ons, delivery or pickup per branch with delivery zones,
  order tracking, reorder and favourites, coupons and offers, push notifications.
- Competitors price the branded app as a premium tier. We can undercut by bundling it with Ubaa, or sell it alone with
  a connector.
- Nobody in our market combines a branded ordering app with a full ERP, B2B price lists and accounting. Foodics is
  POS-centred, and Salla and Zid are retail only. That gap is the selling point for Alomda-type wholesale clients.

## 3. Store publishing: a hard constraint

- **Apple, guideline 4.2.6:** apps made from a commercialised template or an app-generation service are rejected
  unless the content provider submits them. So **each client needs their own Apple Developer account** ($99 / year;
  an organisation account needs a D-U-N-S number). The client invites us as a team member, and we build, submit and
  maintain the app under the client's account, as ChowNow does. This matches the owner's "the app is in the
  client's name" decision. Verify the current guideline text before the first submission.
- **Google Play:** the spam policy rejects many near-identical apps. Google's white-label guidance (2025) asks for a
  **unique store listing per app** and advises the decentralised model, **one developer account per client** ($25 one
  off; organisations go through verification). Each client app must look and read like its own: its name, icon,
  screenshots, description and menu.
- Lead time: an Apple organisation account (D-U-N-S plus Apple's checks) can take 1–3 weeks, so start it at signing.

## 4. Architecture

```
 client app (Expo, per-client build) ──HTTPS──► storefront backend (multi-tenant, own DB schemas)
                                                    │  connector interface
                                                    ├──► Ubaa connector ──► Ubaa ERP public API  (+ webhooks from the outbox)
                                                    └──► sheet connector (later): menu / prices from a spreadsheet, orders by email / panel
 merchant panel (web, part of the storefront) ── incoming orders, menu overrides, branding, offers
```

### 4.1 The app
- One React Native / Expo codebase, **built per client from config**: app name, bundle id, icon, splash, colours,
  font, store id and API base URL in `app.config` per client. EAS Build profiles produce each client's binary.
  Over-the-air updates (EAS Update) push fixes to every client's app without a store review, for JavaScript-only
  changes.
- Arabic RTL first, i18n keys from day one (same rule as the web, CLAUDE.md §9.1). Zod contracts are shared with the
  backend.
- Push through FCM, with one Firebase project per client (each app's own bundle id and APNs key).

### 4.2 The storefront backend: separate from the ERP
- **Its own service**, so it can serve clients who don't use Ubaa. The same stack as the ERP (NestJS, Postgres,
  schema-per-tenant, Kysely), so the team and the tooling carry over. It is **not** inside the ERP's tenant schemas:
  the ERP keeps its isolation (CLAUDE.md §2.3) and is reached only through its API.
- Core domain: catalogue (categories, items, options and add-ons, availability), price, cart, order, the end customer
  (its own auth realm: phone + OTP, separate from ERP users), addresses, branches with delivery zones and hours,
  offers and coupons, notifications.
- **The connector interface** (one per source system):
  `syncCatalog()`, `getPrices(customer?)`, `getAvailability()`, `placeOrder(order) → externalId`,
  `onStatusChange(callback)`, `getStatement(customer)` (B2B only).
  The storefront keeps a cached copy of the catalogue, so the app stays fast and works while the source is down.
  Orders are queued with idempotency keys and retried.
- **Ubaa connector:**
  - menu and prices come from items, variants and price lists; availability comes from stock or a "sold out" flag;
  - a café order becomes a POS / sales order in the chosen branch; a B2B order becomes a sales order for the customer;
  - status flows back from the ERP's outbox events (confirmed, preparing, out for delivery, delivered, cancelled) to
    a webhook on the storefront;
  - it needs a scoped **integration API key** per client in the ERP (read catalogue, create orders, read status),
    under `PlanFeatureGuard` like every optional module.
- **Prerequisite:** stage B's mobile-readiness API (delta sync, idempotency keys, device tokens, FCM, versioning and
  forced update) serves both this product and the reps app.

## 5. MVP for the café pilot

Customer app:
- browse the menu: categories, photos, prices, options (size) and add-ons (extra shot, syrup), sold-out items;
- cart with notes; **pickup** (choose a branch and a time) or **delivery** (address, a zone with its fee and minimum);
- place the order: pay cash at pickup or on delivery; order tracking; push on each status;
- sign in by phone + OTP; order history and **reorder**.

Café side:
- a **web panel** for incoming orders (a sound alert, accept or reject, time to ready, status buttons), working on
  the cashier's tablet;
- in Ubaa, the order also lands as a POS order, so the kitchen ticket, stock and accounting follow the existing flows;
- menu photos, descriptions, featured items and opening hours set in the panel.

Out of the MVP (later): table / QR ordering (Odoo-style), coupons and loyalty, driver tracking, online payment,
ratings.

## 6. Alomda (wholesale) scope, built on the same core

The customer's own price list and credit limit (from Ubaa), a minimum order, units (piece / box / carton), the order
as a sales order for review, order tracking, the **account statement** and open invoices, offers per customer group.
Sign-in by an account the company invites, not open sign-up.

## 7. Phases and rough effort

All after Alomda's go-live, and after stage B item 1 (the mobile-readiness API).

| Phase | Content | Rough effort |
|---|---|---|
| 0 | Clients open their Apple / Google accounts (lead time); design review with the owner | parallel |
| 1 | Storefront backend core + Ubaa connector + merchant panel (orders) | 3–4 weeks |
| 2 | Customer app MVP (café) + per-client build pipeline + push | 3–4 weeks |
| 3 | **Café pilot** at the owner's café: real orders for 2–3 weeks, fixes | 2–3 weeks |
| 4 | Wholesale add-on for Alomda (prices, credit, statement, invited accounts) | 2–3 weeks |
| 5 | Sell to the market: a sheet connector for clients without Ubaa, onboarding checklist, store-listing kit | 2 weeks |

These are rough estimates, with tests, before a detailed breakdown.

## 8. Pricing ideas (for the owner to decide)

- With Ubaa: an app add-on per month per client, below Foodics' app tier; for example a set-up fee that covers
  branding and the first submission, plus a monthly fee for hosting, updates and resubmissions.
- Without Ubaa (sheet connector): a higher monthly fee.
- Store fees (Apple $99 / year, Google $25 once) are paid by the client into their own accounts.

## 9. Open questions for the owner

1. **Store accounts:** each client opens their own Apple and Google developer accounts. Do we handle that for
   them, at a fee, or do they?
2. **Café pilot:** which branch, delivery or pickup only at first, and who receives the orders (the cashier tablet)?
3. **Table / QR ordering** for cafés: in the MVP or later?
4. **Pricing:** a set-up fee plus a monthly fee, and at what level against Foodics / Salla?
5. **Clients without Ubaa:** offer them from day one (the sheet connector), or only Ubaa clients at first?
6. **Hosting:** the storefront backend runs on the same production server as Ubaa or on its own; tied to the open
   hosting decision.

## Sources
- Foodics Online features: https://www.foodics.com/online-features/ ; Egypt pricing: https://www.foodics.com/foodics-pricing-egypt/
- Salla store app FAQ (legacy): https://help.salla.sa/en/article/store-app-faq-legacy/k53vp62hsd1fhyshp4der4w8
- Zid apps via MobiLoud: https://mobiloud.com/use-cases/zid-mobile-app ; MobiLoud pricing: https://mobiloud.com/pricing
- ChowNow branded apps: https://get.chownow.com/products/branded-mobile-apps
- Owner.com: https://capterra.com/p/10002488/Owner/
- Odoo 18 self-order: https://odoo.com/documentation/18.0/applications/sales/point_of_sale/self_order.html
- Apple App Review Guidelines (4.2.6): https://developer.apple.com/app-store/review/guidelines/ ;
  commentary: https://goodbarber.com/blog/apple-app-store-guideline-4-2-6-a862
- Google Play spam policy: https://play.google.com/intl/de_ALL/about/ip-deception-spam/spam/ ;
  white-label tips (Feb 2025): https://support.google.com/googleplay/android-developer/answer/15931448?hl=en
