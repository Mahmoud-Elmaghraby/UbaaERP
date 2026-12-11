# 09: Roadmap, backlog, open questions

## Next, in order (stage A: Alomda web go-live)
1. **Rest of gap-tracker wave A:**
   1. ~~#31 branch bypass on manual movements~~ (done 2026-11-28)
   2. ~~#57 / #61 sales role separation and reps' "own records only"~~ (done 2026-11-28, 0146)
   3. ~~#58 audit trail gaps~~ (done 2026-11-28, 0147)
   4. ~~#59 / #60 / #82 / #83 large-data lists and paging~~ (done 2026-11-28, 0148–0150)
   5. ~~#71–74 purchases~~: discounts (0151), draft editing (#73, 0152), flexible returns (#72, 0153) — done 2026-11-28/29; the invoice list (#74) came with #59 (confirmed 2026-11-29)
   6. ~~#85 FEFO lots written back to the delivery~~ (done 2026-11-29)
   7. ~~#88 returns to a damaged / expired location~~ (done 2026-11-29, 0154)
   8. ~~#97, #101–104 treasury and branches~~ (done 2026-11-29, 0155)
   9. ~~#46 cheque corrections~~ (done 2026-11-29, 0156)

   For each one: benchmark, discuss the design, build, test, deliver. See [06-gap-tracker.md](06-gap-tracker.md).
2. ~~**Reps:** commissions (a fixed % or tiers), monthly targets, a commission report, a payroll link, commission expense / payable accounts~~ (done 2026-11-29, 0157). Later, if wanted: commission by product category or margin, quarterly targets, team / manager overrides, clawback of a collection voided after approval, a rep's own view of their commission.
3. **The rep's van as a warehouse** (design agreed 2026-11-30, see 07), in three deliveries:
   1. ~~The van as a warehouse, the rep ↔ van link, load request → dispatch → receipt, «عربيتي»~~ (done 2026-11-30, 0158).
   2. ~~Selling from the van, «collect now» on the invoice, van returns~~ (done 2026-11-30, no migration).
   3. ~~The rep's settlement (VS-): stock expected vs counted + unload, cash expected vs counted + hand-over, shortage on the rep (loan) or expense, the «unload every day» setting, voiding~~ (done 2026-11-30, 0159). Later, if wanted: customers visited / a visit log, a printed settlement (A4 / 80 mm), a supervisor's dashboard of open settlements per day.
4. **Light fleet** (design agreed 2026-11-30, see 07; part 1 — the vehicle file, drivers, renewals, odometer, maintenance plans and log, alerts — built 2026-11-30, 0160; part 2 — fuel from custody or a station's account, stations' bills, paying maintenance and renewals — built 2026-11-30, 0161; part 3 — rent contracts and months, cost per vehicle, trips with delivery notes and a manifest — built 2026-12-01, 0162 / 0163, decisions confirmed by the owner 2026-12-02 (07). Later, if wanted: automatic proration of a part rent month, a driver's mobile trip screen, a receipt photo on a fill-up, a per-supplier payables account):
   - a vehicle file (plate, licence and insurance renewals, driver);
   - a maintenance log with reminders;
   - delivery trips;
   - cost per vehicle through a cost centre;
   - fuel through custody.
   - An owned vehicle is a fixed asset; a rented one is a recurring expense.
4a. **Precious metals** (a gold / silver and accessories shop prospect; design agreed 2026-12-01, see 07): pieces priced by their own weight × the day's karat price + workmanship, a daily price table entered by hand, old gold / silver bought in POS into a scrap stock. An activity switch; after Alomda's work.
5. **A whole-program simulation of the client's workflow:** order → warehouse delivery with FEFO → invoice → collection. It needs the sales-orders and deliveries switches on in the demo. Then a stress test on a separate staging server. **Simulation done 2026-12-02** (two months, local tenant `alomda_sim4`): 3 defects fixed, weak points W1-W10 waiting for decisions — see [10-simulation-report.md](10-simulation-report.md). The staging stress test is still to do.
6. **Go-live gate** (below), the production server at Tcronix, and an Arabic user guide. Owner 2026-12-10: we hand over the complete system plus the guide; the client sets up its own data (master data, opening balances, branches vs separate companies) — no data import or hands-on setup by us.

## Go-live gate (mandatory before the client's real use)
1. A security review: permissions on every endpoint, server-side module gating, branch isolation, tenant isolation, auth, uploads, no secrets in responses or logs. **Done 2026-12-09** ([11-security-review.md](11-security-review.md)): findings fixed; the five owner decisions were taken 2026-12-11 (HR company-wide, email after go-live, the existing temporary lockout and 15-minute tokens kept, attachments follow their document: fixed).
   - Before go-live from it: ~~the NestJS 11 upgrade~~ (done 2026-12-10: Nest 11.2 / Express 5, throttler 6, event-emitter 3; closes proxy-addr (critical), multer, body-parser, qs, file-type, @nestjs/core; Nest 12 exists but 11 is still patched), then ~~zod 4, react-router 7, i18next, minio / prisma updates~~ (done 2026-12-11: `pnpm audit --prod` clean apart from five minio-only advisories ignored with their reason, see [11-security-review.md](11-security-review.md)).
   - Accounting before go-live ([12-accounting-review.md](12-accounting-review.md)): ~~an account per non-stock purchase line~~ (A3 done 2026-12-11, 0168), ~~void for landed costs~~ (A2 done 2026-12-11, 0169: linked to the freight bill line, voidable), ~~more integrity checks (A7)~~ (A7 done 2026-12-11, no migration: GRNI, commissions payable, fixed-asset cost / accumulated depreciation, and posted documents without an entry on the integrity page). Void for channel settlements (A1) moved out: marketplace channels serve only the parked clothing customer (owner 2026-12-11).
2. ~~Automated scans: `pnpm audit` / Dependabot, Semgrep or CodeQL, and permanent CI isolation tests (company vs company, branch vs branch, a user without permission calling the API directly).~~ Done 2026-12-11: `.github/dependabot.yml`, `.github/workflows/codeql.yml` (runs on GitHub once pushed; the owner turns on Dependabot security updates in the repository settings) and `apps/api/test/e2e/isolation.e2e-spec.ts` in every CI run.
3. OWASP ZAP against staging.
4. k6 load, stress and soak tests on a separate staging server (never the shared Makki server). Owner 2026-12-11: a test server is available for this (to confirm it is not the shared Makki server). Find the concurrency limit, the first bottleneck, and whether PgBouncer is needed.
5. A joint browser pass with the owner: branches, menus, manual entries with parties, the integrity page, the sales / purchase / POS cycles, and the 2026-11-23 → 11-28 corrections, which were checked by harness and Playwright only.
6. A real HR month: attendance → leaves → loans → payroll → payment → reverse / void → the integrity page matches.
7. ~~An upgrade rehearsal on a copy of the data, backups plus a restore drill, error monitoring (Sentry) and alerts.~~ Built 2026-12-11 ([docs/ops/backup-restore-and-upgrade.md](../ops/backup-restore-and-upgrade.md)): `scripts/ops/backup-restore-drill.sh`, `scripts/ops/upgrade-rehearsal.sh`, Sentry in the API and web (off until a DSN is set). Still to do on the real servers: the nightly cron and an off-server copy of the dumps (production server details), the first rehearsal on the test server, and the Sentry account / DSN and its alert rules (owner).
8. Ideally, an external penetration test.
9. **Mandatory two-factor login for Alomda** — **postponed by the owner 2026-12-11: discussed after go-live, not part of the gate for now** (gap #68; owner 2026-12-02: needed at Alomda, recorded, not scheduled yet). TOTP 2FA exists but is opt-in per user. Decisions still open: (a) who must use it — every user, the financial roles only, or chosen per role by the admin (Claude's suggestion: per role, financial roles by default); (b) first login of a required user: set it up before continuing, or a grace period; (c) who unlocks the owner if the phone and the backup codes are both lost (suggestion: platform support after identity checks); (d) reps included or not. About 1-2 days with tests once decided.

## Stage B (about 3–4 weeks after go-live)
1. **The mobile-readiness API:**
   - delta sync / offline;
   - idempotency keys;
   - pagination;
   - device tokens and revocation (refresh is cookie-only today);
   - location storage;
   - FCM push;
   - API versioning and forced update.
2. **The reps app** (React Native / Expo, SQLite, reusing the zod contracts):
   - orders, van sales, collection;
   - visits with location, routes, a live map;
   - offline use;
   - the rep records custody expenses from the phone.
3. **The customers app:** a separate auth realm, the customer's own prices, orders, tracking, statement, offers, a stricter security review. **Owner 2026-12-11:** built as the first client of a white-label mobile storefront product (one app per client under the client's brand, no online payment for now; next market restaurants and cafés, piloted at the owner's café) — see 07, 2026-12-11; design not started.
4. A field test with real reps.

## Backlog (agreed, not scheduled)
- **Inter-company (company groups), approved by the owner 2026-12-10, after the go-live gate (competitive feature, e.g. Odoo inter-company):** the owner links his tenants into a group (both sides opt in, kept in `public`); each company is a customer / supplier of the other; a confirmed sales invoice (and a sales return) to a group company creates a **draft** purchase invoice (purchase return) in the other tenant through the outbox, never posted automatically; item mapping by code / barcode or a mapping table; the seller's ETA submission unchanged. ~1.5-2 weeks with tests. Then a consolidated group report (~1 week). Crosses tenant isolation only through a platform-level, group-scoped path, so the design is reviewed with the owner before building.
- **Performance, from the simulation (2026-12-02, report 10, owner: recorded, not now):**
  - Big stock documents: each line runs ~25 queries one by one inside one transaction that holds the item locks (400-line transfer 48 s, van load ~2 s). Option B first (load product / location / warehouse once per document, ~30-40%, ~1 day), then option A as its own task (batch reads / writes per document for transfers, loads, purchases and stocktakes, ~1-2 s for 400 lines, 3-4 days, careful cost / lot tests, measured with the simulation).
  - Password hashing: `bcryptjs` (pure JS, 12 rounds) runs on the event loop. Real impact is small (refresh tokens last 30 days), matters for many tenants at 9 a.m. or password guessing. Suggested: Node's built-in `crypto.scrypt` on the thread pool, verify old bcrypt hashes and re-hash at login (no new dependency).
- **Accounting and finance:**
  - Print templates and ETA submission for financial credit / debit notes.
  - A customer refund linked to a financial credit note's unallocated balance.
  - Show a voided note's past allocations struck through.
  - #69 for sales invoices: cancel a posted unpaid sales invoice by full return + credit note (same pattern as purchases).
  - The «إلغاء الفاتورة» button on the purchase-invoice page was never clicked through in a browser.
  - The employer's social-insurance share; HR reports should show the liability deductions in the expense.
  - A "recalculate cost for a period" tool that posts adjusting entries for back-dated stock (phase 2 of 0129).
  - Party on automatic journal lines; an employee statement; foreign-currency integrity checks; GRNI vs uninvoiced receipts.
- **HR:**
  - per-employee correction of a posted run (an off-cycle run);
  - mid-month salary changes;
  - a payroll cut-off day other than the calendar month;
  - end-of-service settlement (#20);
  - employee self-service and manager-scoped approvals;
  - overtime approval (#23);
  - employee import (#22);
  - HR reports (#25);
  - direct ZKTeco sync.
- **Custody, Odoo-style:** request and approval before funding; an expense report grouping the settlement vouchers; settlement from the mobile app.
- **A formal competitor benchmark matrix per module**, with sources, ours vs Daftra / Qoyod / Wafeq / Odoo. It doubles as a sales sheet.
- **Client onboarding safeguards:** a setup session with a signed settings record, a 1–2 week parallel run, a joint first month-end close.
- **Settings hub phase 4:** fixed or editable document numbers, inventory settings and the negative-stock policy moved into the hub, dropping the old `tenant_settings` columns (needs approval).
- **Product:**
  - promotions, loyalty, gift cards;
  - ETA signing and submission;
  - desktop auto-update and code signing, an off-machine backup;
  - a real email provider;
  - the platform admin panel;
  - renaming the desktop folders to Ubaa (upgrade-safe plan);
  - installer artwork.
- **Tests:** the `hr-leaves` flake (fixed 2026-12-01: the 0130 integration suites — all 49 pass — and the `pos-operations` / `channel-settlements` E2E — all 23 pass).
- **Later, priced separately for Alomda:** the customers app, fleet beyond light, a fingerprint-device link, ETA, manufacturing (BOM, production orders, material issue, finished-goods lots, costing).

## Open questions
| For | Question |
|---|---|
| Alomda | Are shops with different partners separate legal entities (their own registration, how stock is charged, profit split, expenses)? If yes, a separate tenant with inter-company invoices |
| Alomda | A real fingerprint export; counts of reps, shops and vehicles; the real master data; quote / contract approval. Owner 2026-12-10: Alomda will never hand over real opening balances, and the client does its own setup from the user guide |
| Clothing customer | **Parked entirely by the owner 2026-12-10** — no work on the Jumia import or the next release until the owner reopens it |
| Owner | Hosting for other clients; bank overdraft; ETA signing strategy; desktop folder rename |
| Musab | Hosting Ubaa on his server long term; demo DB backups |
