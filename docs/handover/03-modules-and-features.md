# 03: Modules and features (state at `c002f50`)

Web routes are shown in `/path` form. Each section lists what exists today; known gaps are in [06-gap-tracker.md](06-gap-tracker.md) and [09-roadmap-backlog.md](09-roadmap-backlog.md).

## Settings (`/settings/:section`)
- **Company:** company profile and print header, currencies and exchange rates (multi-currency is a toggle), document numbering.
- **Branches:** exactly one main branch, which is protected (0130).
- **Taxes:** tax rules, including table tax and withholding.
- **Custom fields:** custom fields with a dynamic form engine; print templates.
- **Settings hub:** one central `app_settings` store, rendered from the `APP_SETTINGS` registry, and audited.
  - Sales: discount limit, below cost / minimum price, rep required, return window, invoice policy `ordered`/`delivered`.
  - Documents: future dates, back-dating.
  - POS: rounding.
  - Purchases: approval amount, price above last price, over-receipt tolerance, supplier invoice number required.
  - HR: day-rate basis, lateness allowance, overtime multiplier, absence deduction days.
- **Modules page:** plan modules (accounting, hr…) and activity switches (quotations, sales orders, deliveries, POS, reps, cheques, marketplaces, installments, multi-currency, attendance…).
  - A module can't be switched off while postings are pending (#56).

## Users and permissions
- **Users:** login with JWT access token + httpOnly refresh cookie, rotation, single-flight refresh with a cross-tab lock, optional TOTP 2FA with backup codes, password reset and invites, rate limiting, lockout.
- **Roles:** custom roles plus role templates.
- **Permissions:** granular per module.
  - inventory 0082, sales/purchases 0117, accounting 4 levels 0137, hr 0123+.
  - Owner protection: the Owner can't be locked out or demoted.
- **Branch access:** `user_branch_access` is enforced by a global interceptor (0130).
- **Audit trail:** a domain audit listener plus `@AuditChanges` on config controllers. Each user's screen shows last sign-in and recent activity.

## Inventory (`/inventory/...`)
- **Products:** product master with variants (size × colour), per-variant prices and factory codes, barcodes, pack barcodes and scale barcodes, images, categories and brands.
  - Several units (carton / box / piece) with factors, unit barcodes and unit prices.
  - Excel import, including pack units (#33).
  - Label printing (Code 128, the item code as the barcode).
- **Warehouses:** warehouses with locations. The DEFAULT location is locked (#29).
- **Lots and expiry:** lot / serial / expiry tracking with FEFO. Expired lots are skipped on transfers (#30). Lot trace, expiry report.
- **Stock documents:** transfers (dispatch / receive, in transit), stock adjustments with reasons, stock counts (snapshot-based, #28), opening balances, landed costs.
- **Reports:** item card, stock as of a date, valuation, low stock, movement analysis, slow movers.
- **Business date:** `movement_date` on every movement (0129). Reports use the document date; weighted-average cost runs in recording order.
  - A back-dated purchase or GRN warns when the items were already sold after its date.
- **Stock policy:** stock never goes negative, with a quick-add path.
  - The stock check takes a per-item advisory lock and subtracts the quantities of outbox events not yet processed (#32, #42).
- **Accounting:** inventory postings go through the outbox (see 04).

## Purchases (`/purchases/...`)
- **Suppliers:** opening balance, statement, payables aging.
- **The document chain:** requisitions → RFQs / supplier quotations → purchase orders → goods receipts → purchase invoices.
  - "Direct invoicing": when goods receipts are switched off, the invoice makes its own receipt.
- **Returns and notes:**
  - Purchase returns, with an automatic purchase debit note.
  - **Financial debit notes** (0143, no return; price difference / rebate / damage). One «إشعارات الخصم» list shows both kinds.
- **Discounts (0151, #71):** line and document discount, percentage or fixed, on purchase orders and purchase invoices (direct invoices too). An order's discounts carry to its invoice unless the invoice says otherwise (a fixed one in proportion to what is invoiced). A goods receipt costs the goods at the order line's net unit cost, so a trade discount lowers stock cost (IAS 2); a 100% line works as free / bonus goods.
- **Supplier payments:** cash, bank or cheque, with allocations; an issued cheque can be cleared. An allocation may include an **early-payment discount** («خصم مكتسب», 0151), on a new payment only.
  - **A posted payment can be voided** (0141). A cheque the bank already cleared can't be voided.
- **Cancel a posted purchase invoice** (0144): it creates a full return of its own receipt plus a debit note. It is refused when the invoice was paid, has a debit note, is not direct, already had returns, carries landed costs, or its stock is gone.
- **Controls:** supplier price lists, price history, an above-last-price check, an approval threshold, over-receipt tolerance.
- **Reports:** purchase analysis by supplier / item / branch.

## Sales (`/sales/...`)
- **Customers:** customer groups (with their own AR account), credit limit, payment terms, rep, price list, opening balance.
  - Bulk customer import from Excel with opening balances (#89).
- **The document chain:** quotations → sales orders → deliveries → sales invoices.
  - Each step can be switched off; direct invoicing makes its own delivery.
  - Invoice policy setting: invoice by ordered or by delivered quantity (#84).
- **Receipts:** payments received with allocation, a settlement / early-payment discount, and bank / cheque.
  - **A posted receipt can be voided** (0141) while its cheque is still in hand.
- **Returns and credit notes:**
  - Sales returns produce sales credit notes.
  - **Financial credit notes** (0142, no stock; reasons: discount / price difference / damaged goods / write-off / other). They are applied to invoices, and the rest stays as customer credit.
  - One credit-notes list shows both kinds.
- **Customer refunds.**
- **Activities (each a switch):**
  - **Installments:** collection plans on invoices, with an installments-due list.
  - **Cheques:** received and issued registers under Treasury (`/treasury/cheques`); collect / bounce / endorse; corrections (0156): undo a collection / clearing, re-present a bounced cheque, bounce an issued cheque, edit number / bank / due date, and each cheque's history («السجل»).
  - **Sales reps** (`/sales/sales-reps`), with an optional link to an employee (0131).
  - **Reps' commissions (0157)** (`/sales/commissions`, setup at `/sales/commissions/setup`): plans — a fixed % or tiers on the monthly target's achievement (the reached tier's rate on the whole amount), on invoiced sales net of returns or on collections (pre-tax share); one plan per rep; monthly targets per rep (copy from last month). The monthly sheet (CS-) is computed from the books with a drill-down to every counted invoice / credit note / receipt, takes hand adjustments with a reason, is approved from the month's last day (recomputed first, refused as stale if anything moved) and booked Dr commission expense / Cr commissions payable. Reps linked to an active employee while HR is on are paid with the payroll (a read-only 'commission' pay adjustment in the first open payroll month); the others from a treasury (CMP-, voidable). Excel export. Permissions `sales.commissions.view / manage / approve`.
  - **Reps' vans, part 1 (0158, switch «عربيات المناديب» `sales.vans`, off by default):** a warehouse of kind «عربية مندوب» with a «load from» warehouse; the rep form links one rep to one van (`sales_reps.van_warehouse_id`). The rep (`inventory.van.use`, no storekeeper keys) works from «عربيتي» (`/inventory/my-van`): the van's stock, his load requests (a draft transfer from the load-from warehouse into his van, `/van-loads`), and «تأكيد الاستلام» once dispatched (a short line is written off like any transfer). The storekeeper sees the requests as drafts in «التحويلات» and edits / dispatches them there. A rep only ever reaches his own van; a warehouse's kind is locked after its first movement or while a rep holds it.
  - **Reps' vans, part 2 (no migration):** a direct invoice from a van is an on-the-spot sale, like POS — its own order and its own delivery out of the van even when sales orders / deliveries are switched on, always counted for the van's rep (`VAN_SALE.REP_MISMATCH`). A rep who holds a van invoices directly only from it (no warehouse given = his van, `VAN_SALE.OWN_VAN_ONLY`); orders for later warehouse delivery stay open to him. **«ترحيل وتحصيل» (collect now)** on any draft invoice: `POST /sales-invoices/:id/post {collect: {amount, paymentMethod, treasuryId?, cheque?}}` posts the invoice and creates + posts a receipt allocated to it in one transaction (needs `sales.payments.post` too; a cheque needs the cheques switch); only the unpaid rest is held against the credit limit. A van sale's cash goes to the van rep's own box (his user's personal default — his custody, `VAN_SALE.NO_REP_BOX` if none), whoever enters it. Returns of a van sale go back into the van (sellable) or its damaged location (#88). Role template «مندوب عربية» (`vanRep`).
  - **Reps' vans, part 3 — the rep's settlement (0159, `/inventory/van-settlements`, «تسويات المناديب», link from «عربيتي»):** one draft per van (VS-). Creating it takes a snapshot (`count_at`): every item / location / lot on the van with the period's flows since the last approved settlement's count (opening, loaded, returned, sold, out, adjusted, expected = on hand at the count) and the rep's own box (his user's personal default) with its expected cash (opening + collections − custody expenses − earlier hand-overs ± other); cheques he took on his invoices in the period, ticked as handed over; for review, unpaid credit sales per customer and the returns into the van. Selling goes on while counting; «تحديث الصورة» re-snapshots keeping the counts. The rep (`inventory.van.use`, own van) or a supervisor (`inventory.van_settlements.manage`) counts stock (items found but not listed can be added, also into the damaged location) and cash and sets the hand-over (default the whole count). A supervisor (`inventory.van_settlements.approve`) approves — never the rep himself (`VAN_SETTLEMENT.SELF_APPROVAL`) — choosing per settlement: cash / stock shortage on the rep (one HR loan, installments from next month; needs the rep linked to an employee and HR on), an expense, or paid in cash now; an outside agent defaults to expense. Approval adjusts the van (reference `van_settlement`), unloads (lines' unload quantities; everything with the setting «تفريغ العربية كل يوم»; the damaged location always) as transfers dispatched to the van's «load from» warehouse (main → default, damaged → its DAMAGED location) for the storekeeper to receive, moves the hand-over into the chosen box (default: the van branch's default cash box) and posts one entry. With «تفريغ العربية كل يوم» on, a van that moved stock on an earlier day after its last approved count can't be loaded (`VAN_SETTLEMENT.PREVIOUS_DAY_OPEN`). Settings hub › Sales › «عربيات المناديب»: `sales.vanUnloadDaily`, `sales.vanShortagePrice` (cost / selling). Void: see 04.
  - **Marketplace channels:** Jumia / Amazon / Noon, channel price lists, settlements with fees and refunds.
  - **POS** (`/sales/pos`):
    - sessions per warehouse and treasury, opening float, X/Z reports;
    - several tenders by treasury, held carts, returns and exchanges;
    - the cash drawer (`from_treasury` from the shift's branch with a supervisor / `to_treasury` to any branch);
    - a walk-in customer.
- **Price lists:** signed ± % lists, category rules, per-item prices, Excel in and out.
- **Reports:** sales analysis by product / category / size-colour / cashier / channel / rep / branch; receivables aging and statements.
- **ETA:** the credentials screen exists. The signing and submission engine is **not built**.

## Treasury (`/treasury/...`)
- **Treasuries:** cash boxes, bank accounts and **custodies (عُهد, 0138)**, each with a branch and a chart account.
  - A custody belongs to an employee and has a limit, a settlement deadline and an optional standing float. It may be overspent, which means the company owes the holder.
  - The unreturned balance can become a salary-deducted loan (`POST /hr/loans/from-custody`).
- **Vouchers:** expense, income and transfer vouchers. They are date-guarded, need an item account, and carry a cost centre. A cancelled voucher's reversal goes to the voucher's own branch.
- **Access (0155):** per user, deposit / withdraw rights per treasury and a personal default box (user page «الخزائن المتاحة»); the default cash / bank box is per branch. Any branch can transfer to any company treasury (cash to HQ); incoming transfers show in the receiving branch («وارد»).
- **Statements:** each treasury statement shows every source through the movement registry: receipts, payments, vouchers, POS, loans, payroll, manual journal lines, and the voids of all of these.
- **Also here:** expense / income categories, bank reconciliation (statement import, duplicate check, matching), the cheque registers.

## Accounting (`/accounting/...`, plan module)
- **Chart of accounts:** account levels, a cost-of-sales flag (0133), system accounts.
- **Journal entries:**
  - manual, recurring and automatic;
  - server paging and filters, bulk post, a printed سند قيد;
  - optional review / approval of automatic entries;
  - auto entries can't be reversed by hand;
  - manual lines on control accounts need a party or treasury (0132).
- **Periods and years:** fiscal years and periods, close / reopen, year-end closing.
  - A close is refused while drafts or pending / failed accounting events exist (unless forced).
  - A closed-period guard covers every source document.
- **Reports:**
  - trial balance with opening / movement / closing, levels, branch and cost-centre filters;
  - general ledger (group accounts, filters, description fallback);
  - income statement with gross profit and a branch filter;
  - balance sheet, VAT report, budgets.
- **Other:** cost centres, fixed assets (monthly depreciation, each asset on its own), prepaid expenses / deferred revenue amortisation (0136), budgets.
- **Mappings:** accounts per category / customer group; a gross-discount display option; settlement discounts (0135).
- **Ledger integrity page** (`/accounting/integrity`): each sub-ledger against the GL.
- **Permission levels:** `accounting.view` / `manage` / `approve` / `periods` (0137).

## HR and payroll (`/hr/...`, plan module, off by default)
- **People:** org structure (departments tree, job titles), the employee file (status, end of service, payment method, custom fields, attachments).
- **Salaries:** salary components (earning / deduction, fixed / %), salary history.
  - A deduction can carry a **liability account**, e.g. social insurance (0139).
- **Attendance:** shifts and holidays, attendance imported from fingerprint exports (generic column mapping, big months chunked, #15), the daily sheet.
  - `attendance_tracked = false` for reps and drivers, so they get no absence (#16).
- **Leaves:** leave types, yearly balances, requests and approvals.
- **Loans and adjustments:** employee loans (request → approve → disburse from a treasury → installments → cash repayment, postpone); bonuses and penalties by amount or days.
- **Monthly payroll run:**
  - draft → posted → paid;
  - absence / lateness / overtime are suggestions HR can override;
  - pay from a treasury, all lines or by payment method; bank transfer Excel;
  - payslip and register printing.
- **Corrections (0145):**
  - void a salary payment;
  - reverse a posted run, which opens a corrected draft automatically;
  - void a loan payout that nothing was repaid on;
  - void a cash repayment;
  - every installment payment is traced (`hr_loan_settlements`);
  - posting recalculates first and refuses a stale draft (#18).
- **Reports:** HR overview (headcount, hires / leavers, payroll cost by month and department, open loans, expiring IDs).
- **Payroll accounting:** the expense debit is split by each employee's branch.

## Fleet (`/fleet/...`, activity switch «الأسطول» `fleet`, off by default)
- **Part 1 (0160, built 2026-11-30):** the vehicle file only — no money moves yet.
  - **Vehicles** (`/fleet`, `/fleet/vehicles/:id`): plate, type, make / model / year, chassis / engine, fuel, tank, branch, status (active / in workshop / out of service / retired), owned or rented. Each vehicle gets its own **cost centre** (code = the vehicle's code VH-, name «عربية <plate>») when it is created; every later fleet cost will carry it. An owned vehicle may link its fixed asset; a vehicle may link a rep's van warehouse (0158) — each at most once. The driver is his own employee (or a name when HR isn't used) and is often not the rep; driver history, a new assignment closes the current one the day before.
  - **Odometer:** a log (manual / from a maintenance record) that never goes backwards (`FLEET.ODOMETER_BACKWARDS`); the vehicle keeps its highest reading. A record's reading goes with the record.
  - **Renewals** (`/fleet/documents`): traffic licence, insurance, inspection, driver's licence (an employee's or a named person's), other; expiry and remind-before days; renewing adds a new row and keeps the old one as history.
  - **Maintenance** (`/fleet/maintenance`): service types (`/fleet/service-types`, 6 seeded, default km / months), a plan per vehicle and type (every X km and / or Y months, remind-before km / days, a baseline for work done before the program), the maintenance log (MS-, items by type or free text with amounts, odometer, workshop name or a supplier; voided with a reason). A plan counts from the latest record that included its type, else its baseline.
  - **Alerts** (`/fleet/alerts`, also on the list and each vehicle): expired / due-soon renewals and overdue / due-soon maintenance, computed live (there is no notification store; email later).
  - Permissions: `fleet.view`, `fleet.manage` (the file, drivers, renewals, plans, types), `fleet.services.manage` (maintenance records, odometer). Branch access: a vehicle and its records belong to the vehicle's branch.
- **Part 2 (0161, built 2026-11-30): the money side** — fleet documents with their own outbox events (`fleet.cost.posted` / `.voided`), Accounting listens; every expense line carries the vehicle's cost centre.
  - **Fuel** (`/fleet/fuel`, a «الوقود» tab on each vehicle): the fuel log (FL-) — litres, amount, odometer (joins the odometer log), station, driver (default the current one). Paid from a treasury (default the driver's custody; a custody may go negative like an expense voucher; any other box needs the cash and the user's withdraw right) → posted at once; or on account at a station (a supplier, needs Accounting) → posted by the station's bill. km per litre per fill-up (from the previous reading) and a consumption tab per vehicle and period (litres, km, km / l, cost per km). Voided by mirror; a billed fill-up only through its bill. `fleet.fuel.record`: a driver records fuel for the vehicle he currently drives, from his own custody or on a station's account.
  - **Stations' bills** (`/fleet/station-bills`, SB-): pick the station and the period, the open on-account fill-ups come ticked, the station's invoice number and (optional) its printed total, which must match to the piastre. Posting: Dr fuel per vehicle cost centre / Cr AP naming the station → its statement, balance and the normal supplier payment. Voiding mirrors it and frees the fill-ups (the bill keeps its list).
  - **Paying maintenance and renewals:** a maintenance record and a new / renewed licence take how they were paid — not here, a treasury, or on the supplier's account (the workshop / the issuer). A paid renewal's payment is voided on its own before the row can be deleted.
  - **Settings:** «بنود مصروفات العربيات» on the fuel page — the treasury expense item fuel / maintenance / licences post to (seeded: 5296 / 5297 / 5298, owner's pick 2026-11-30).
- **Part 3 (built 2026-12-01, not committed yet): rent, cost per vehicle, trips.**
  - **Rent of a rented vehicle** (0162; «الإيجار» tab on a rented vehicle, review at `/fleet/rent`): a contract (VR-) with the lessor as a supplier — start date (due on that day each month), planned end, monthly amount, lessor reference, the expense item (default «إيجارات», 522, `fleet_settings.rent_category_id`). One open contract per vehicle; owned vehicles are refused. Its history: amount changed from a date, paused / resumed (paused months are never caught up), ended on the return date, auto-post on / off. The fleet schedule (`FleetSchedulerService`, hourly, plus «اعمل المستحق دلوقتي») makes one month (RT-) per due date, never twice: a **draft for review** by default (the reviewer may edit the amount, e.g. a part month — no automatic proration), posted in bulk or skipped; or posted at once when the contract auto-posts (a closed period falls back to a draft). Posting: Dr the rent item on the vehicle's cost centre and branch / Cr AP naming the lessor → paid by the normal supplier payment. A change that would rewrite a posted month is refused (`FLEET.RENT_ALREADY_CHARGED`) until that month is voided (mirror); drafts in the affected range are re-priced or dropped. Contracts: `fleet.manage`; months: `fleet.services.manage`.
  - **Cost per vehicle** (`/fleet/costs`, needs Accounting): the posted ledger by each vehicle's cost centre for a period, split into fuel / maintenance / licences / rent (the fleet items' accounts), depreciation (the fixed assets' expense accounts) and other; km in the period from the odometer log, cost per km, litres and L/100 km from the fuel log.
  - **Trips** (0163; `/fleet/trips`, «الرحلات» tab on each vehicle): TR- — vehicle, date, driver (default the vehicle's current one; an employee or a name), helper, optional rep (default the rep whose van it is), route / area, purpose, notes. planned → **out** (time + optional odometer, joins the odometer log as `trip`) → **returned** (time + odometer, never below the out reading; km shown), or cancelled while planned. One trip out per vehicle. When deliveries are on (`sales.deliveries`), **confirmed** delivery notes from the vehicle's branch's warehouses are loaded in order while planned (a note sits on one live trip; one that came back can go out again), each marked delivered / returned while out (or corrected after), and the trip comes back only when none is pending. Marking moves no stock and no money (goods back → a sales return; collection stays on receipts / «collect now»). **Manifest** print (`vehicle_trip`). Permissions: `fleet.trips.manage` (plan, edit, cancel, load), `fleet.trips.drive` (a driver takes out, marks and brings back only the trips he drives — matched through his employee's login; sees only those).
  - The settings numbering tab now lists every fleet document (VH-, MS-, FL-, SB-, VR-, RT-, TR-).
- **Later (not built):** email reminders, collection by the driver with a trip cash settlement, GPS / live map (stage B reps app). See 07 (2026-11-30 and 2026-12-01).

## Cross-cutting
- **Printing:** a central print service, one provider per document (A4 and 80 mm), totals in words.
- **Attachments:** generic per entity; local storage or MinIO.
- **Statements:** customer / supplier ledgers include manual journal lines naming the party, and the void rows.
- **Home dashboard:** live KPIs (this month by default), attention items, branch filter.
- **Demo seed:** `apps/api/src/database/demo/` builds the Alomda demo through the API.
- **Desktop:** Electron app, installer, logs, repair, pre-upgrade dump.

## Not built yet (main items)
- Fleet.
- Manufacturing (dropped for now).
- The mobile apps and the mobile-readiness API.
- ETA signing and submission.
- Promotions, loyalty, gift cards.
- The platform admin panel (design in `claude-context/project-docs/platform-admin-plan.md`).
- Desktop auto-update and code signing.
- A real email provider.
- Employee self-service.
- End-of-service settlement.
- The employer's social-insurance share.
