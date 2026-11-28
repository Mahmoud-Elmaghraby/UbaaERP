# 01: Product, clients, commercial

## Product
- **Name: Ubaa** (decided 2026-11-17), always in Latin letters. Brand assets and usage rules are in [`docs/brand/`](../brand/README.md).
- **Colours:** navy `#0B2D4D` (the default accent), blue `#0F77C8` (the companion colour and dark-mode palette), orange `#FF8A00` (logo only).
- **UI font:** Cairo, bundled through `@fontsource/cairo`.
- The desktop install and data folders, `productName` and the firewall rule are still called **"ERP Platform"**. Renaming them would break in-place upgrades and needs a separate upgrade-safe plan.
- **Seller:** Tcronix, represented by Eng. Mahmoud Elmaghraby. The source code stays with Tcronix; customers get a perpetual licence to use the software.
- **Two targets, one codebase:**
  - Web SaaS: NestJS API, React web app, PostgreSQL schema per tenant.
  - Windows desktop: Electron, with a bundled PostgreSQL, offline.

## Customers

### 1. Clothing brand: the first live customer (desktop)
- **Releases:**
  - **0.1.0** was installed on 2026-10-15.
  - **1.0.0**, the first Ubaa-branded release, was built on 2026-11-18 (`Ubaa-Setup-1.0.0.exe`). Its upgrade rehearsal over 0.3.0 is still to be done.
- **How they work:**
  - They buy from factories.
  - They sell in a shop (wholesale and retail) and online on Jumia / Amazon / Noon, each at its own price.
  - Every size and colour has its own factory code.
  - They use no taxes.
- **Features built for them:**
  - channel price lists;
  - POS exchange;
  - size × colour grids;
  - marketplace settlements;
  - the label printer;
  - scanning on the Arabic keyboard layout.
- **Waiting on them:** the Jumia **Orders** export, for a daily import.
- **Next release for them** will carry migrations 0129+ (business dates, branches, the accounting phase, corrections). An upgrade rehearsal on a copy of their data comes first.

### 2. «العمدة» (Alomda): candy and chocolate distributor, the main prospect (web)
- **What they need:**
  - HR and payroll from fingerprint exports;
  - inventory with lots, expiry and FEFO;
  - carton / box / piece units;
  - wholesale and retail through price lists;
  - reps with commissions and targets, who sell from the van;
  - shops that work as POS, each with its own warehouse;
  - a fleet;
  - later, a reps mobile app with a live map.
  - They are not registered for ETA e-invoicing.
- **Demo:** https://ubaa.tcronix.com, company `alomda`, `owner@alomda.demo` / `Demo@2026`.
  - The data was seeded through the API by `pnpm --filter api db:seed-demo`: about 60 real products, 3 branches, 25 customers, 14 employees and about 92 days of activity.
  - Details are in [08-dev-ops-delivery.md](08-dev-ops-delivery.md).
- **Quote TC-2026-001** (2026-11-18), valid for 30 days:
  - **150,000 EGP** for the full ERP, the Android reps app (offline, live map), a manufacturing module, setup, data import, training and 2 weeks of hypercare.
  - Payments: 40% at signing / 30% at ERP go-live / 15% at reps-app delivery / 15% at manufacturing delivery.
  - Maintenance: 30,000 EGP for year 1, paid upfront from go-live. Response times: critical 2 h, normal next business day, question 2 business days.
  - Paid by the client, in the client's name: servers, domain, offsite backups, the Play developer account, maps and SMS.
  - Priced separately later: the customers' app, fleet, a direct fingerprint-device link, ETA.
  - Assumptions still to confirm: unlimited users, the 24-week schedule, 4 training hours a month inside maintenance, prices exclude VAT.
- **Delivery plan, agreed 2026-11-20** (it supersedes the ordering in the quote):
  - Manufacturing is **dropped for now**.
  - **Hosting is on Tcronix's server.** The client pays its cost, the code never reaches the client, and the client gets a daily data backup.
  - **Stage A, the web system** (target 2026-11-30, slipping):
    1. Gap-audit fixes.
    2. Accounting additions.
    3. Reps commissions and targets, and the van as a warehouse.
    4. Light fleet.
    5. A whole-program simulation and stress test on a **separate staging server**.
    6. The production server, the client's data import, training and the go-live gate.
  - **Stage B, about 3–4 weeks after go-live:**
    1. A mobile-readiness API layer.
    2. The reps app (React Native / Expo, Android).
    3. The customers app.
    4. A field test.
- **Go-live gate:** see [09-roadmap-backlog.md](09-roadmap-backlog.md) §Go-live gate.
- **Waiting on the client:**
  - Are the shops owned with different partners separate legal entities? If so, each becomes its own tenant later.
  - A real fingerprint export.
  - Counts of reps, shops and vehicles.
  - Their real data (items, customers, suppliers, opening balances, employees).
  - Approval of the quote and contract.

### 3. Marble / tile engraving workshop: discovery only
- Hypothesis: a light Job Orders module.
- The question sheet is in `docs/customers/engraving/`, and the notes are in `docs/claude-context/project-docs/engraving-customer-discovery-2026-10-16.md`.

## Competitor references used throughout
- **Odoo:** the large-ERP reference.
- **Daftra, Qoyod, Wafeq:** the regional MENA references.
- Also consulted at times: Zoho (Books, Inventory, Payroll), SAP B1, Business Central, NetSuite, ERPNext.
- Every financial flow is benchmarked before it is designed. The design docs record how each competitor does it; see [07-decisions-log.md](07-decisions-log.md).
