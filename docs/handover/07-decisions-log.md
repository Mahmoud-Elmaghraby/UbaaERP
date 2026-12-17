# 07: Decisions log (the owner's decisions, newest first)

Each entry gives the date, the decision, and the reason or benchmark behind it. Older decisions (Aug to Nov 12) are in the `docs/claude-context/` docs.

## 2026-12-17: Who collected a receipt and «collections per rep» (#95) — owner approved the design
- **Decision:** every customer receipt records the rep who collected the money (`collected_by_rep_id`). Default: the recording user's own rep, else the customer's rep; the accountant may pick another rep or nobody, and change it later (`PATCH /payments-received/:id/collector`, `sales.payments.post`, audited; not on a cancelled receipt). A rep limited to their own records is always recorded as the collector of what they enter, and may only name themselves.
- **Scoping:** a rep's own receipts are now those of their customers **or** those they collected (a rep collecting on another rep's route sees it).
- **Report:** «تحصيلات المناديب» (`GET /sales-reports/collections`): posted, not-voided receipts by collector plus a «no collector» row — count, total, cash / cheques / other, allocated vs unallocated; company currency only; a limited rep sees only their own row; a row opens the receipts list filtered by that collector.
- **Commission unchanged:** commission on collections still goes to the invoice's rep (the seller), not the collector.
- **Benchmark:** Daftra «Payments by Staff» report with a «Collected By» filter, details / summary views; Odoo only through an add-on (payment report by salesman); Zoho Books only splits overdue balances by salesperson.

## 2026-12-17: Price lists by unit and by date (#92) — owner approved the design
- **Decision:** a price list row may name a trading unit (carton, sack): a carton line takes that price as-is, its quantity breaks counted in cartons; without one it falls back to the base-unit price × the unit's factor, as before. Rows may carry dates (a temporary offer), which win over the undated price while in force; the whole list may carry validity dates too. Dates are checked against the document's date (an invoice's date; today for other documents).
- **Where:** the shared pricer (`libs/shared-kernel/src/pricing/pricer.ts`), so the web, POS and the storefront / integration API price alike.
- **Benchmark:** Odoo pricelist rules (min quantity, start / end date per rule, list validity period; price per unit or packaging only through add-ons); Zoho Inventory price lists (unit and volume pricing, no dates — an open request in their forum).
- **Not in Excel:** the price list's Excel import / export still carries base-unit, undated rows only; unit prices and offers are edited on screen.

## 2026-12-17: Stock reservation on sales orders (#93 / #35) and «close the rest» (#90) — owner approved the design
- **Decision:** a sales order names the warehouse it is delivered from (default: the branch's only active warehouse; the user can pick; deliveries default to it). A confirmed / partly delivered order that is not closed **reserves** its undelivered rest there: (ordered − confirmed deliveries) × unit factor, **computed on read, never stored**. Available = on hand at the sellable location (expired lots left out) − confirmed documents about to take it out − reserved.
- **Rule:** setting `sales.stockReservationMode` allow / warn / block (default **warn**), checked on confirm through the existing sales limits; block refuses unless the user holds `sales.override_limits`, and refuses an order with no warehouse.
- **Close the rest:** reason required (audit log), only with no draft delivery; the rest is no longer reserved nor in the customer's credit exposure, no more deliveries, and invoicing bills only what was delivered. Same permission as cancel.
- **Benchmark:** Odoo (reservation on confirm, «reserve manually / at confirmation» methods), Zoho Inventory (committed stock vs available for sale), Business Central (reservations, available-to-promise). Computed reservations follow Zoho's «committed» model: nothing to keep in sync, nothing to repair.
- **Phase 2, not built:** warnings when a stock transfer, a van load or a POS sale takes stock reserved for orders; reserving by lot / location.

## 2026-12-11: Storefront build order — Alomda's wholesale version first (owner)
- **Decision (owner, later the same day):** build the storefront's first vertical for **Alomda's customers (wholesale)**, then restaurants and cafés (the café pilot moves to phase 1b). Same product and architecture; only the order of verticals changed.
- **Why (proposed by Claude, accepted):** Alomda is the only client on Ubaa, so it gives real feedback; per-customer prices, credit, statement and open invoices already exist in the ERP; the MVP is smaller (no modifiers, delivery zones, hours or SMS OTP; the order lands as a draft sales order for review).
- **Plan:** [storefront-phase1-plan.md](../product/storefront-phase1-plan.md), written for review; no code until the owner reviews it.
- **Owner's answers (same day), plan approved to start:** sign-in by **both** a staff invite code and self sign-up approved and linked by staff (never auto-linked by phone without an SMS check; no SMS provider now); orders land in the customer's default branch set by staff; stock not shown in phase 1; minimum order unknown yet, not built.

## 2026-12-11: A white-label mobile storefront product — direction agreed, design not started
- **Idea (owner):** a mobile ordering app ("a store on the phone") sold to restaurants, cafés and companies, flexible enough to sit on top of Ubaa ERP or any other system, while also serving Alomda.
- **Decisions:**
  - **One app per client**, published under the client's own name and brand (nothing under our name for now).
  - **No online payment** for now (cash / on delivery / account).
  - **First market after Alomda: restaurants and cafés.** The owner has a café to pilot it.
- **Direction proposed by Claude (not yet approved as a design):** one React Native / Expo codebase built per client from config; a storefront core (catalog, prices, cart, orders, customer accounts, offers, push) in its own backend, separate from the ERP so it can serve clients without Ubaa; connectors to the source system — Ubaa first (orders land as sales orders, status back through the outbox events), later a spreadsheet connector for shops with no system; vertical add-ons (restaurants: menu, modifiers, delivery / pickup; wholesale: per-customer prices, minimum order, credit, statement). Alomda's customers app (stage B item 3) is built as this product's first client, so nothing is built twice.
- **Still open:** competitor research (Zid, Salla, Shopify, Egyptian restaurant ordering apps) and a design document with cost and timing, before any code (CLAUDE.md §17.3: a new product).
- **Later the same day:** research and the design proposal done ([docs/product/mobile-storefront-design.md](../product/mobile-storefront-design.md)). **The owner approved starting the build now**, in parallel with Alomda's go-live (the remaining gate items wait on the owner, not on development), as long as it delays nothing. The design's open questions (store accounts, the café pilot's details, QR ordering, pricing, clients without Ubaa, hosting) are postponed: the build keeps room for each answer. Store accounts only block publishing, not development (Android test builds install directly for the pilot).

## 2026-12-09: A dedicated «عهد الموظفين» account in the default chart — owner's yes
- **Problem (found while fixing the fleet-costs e2e test):** a custody must post to its own account (`TREASURY.CUSTODY_ACCOUNT_SHARED`), but the default chart's only candidate was 117 «عهد وسلف موظفين», the employee-advances mapping, so every new tenant's first custody was refused until an account was added by hand.
- **Decision:** migration 0166 adds 1110 «عهد الموظفين» under 11 and renames 117 to «سلف الموظفين» (only while it still has the template name). A new custody with no account chosen takes the account the existing custodies share, else 1110 — server-side, so it works for a user who can't see the chart too. No accounting-settings mapping (a mapped account is what a custody may not use). The simulation uses 1110 instead of adding its own account.

## 2026-12-06: A voided or skipped rent month is made again by hand (W8) — owner's pick
- **Decision:** option A of three — a «أعد إنشاء إيجار الشهر» button on a voided or skipped rent month makes a new draft month (new RT- number) at the contract's amount for that month, naming the month it replaces; the reviewer edits and posts it as usual. Not B (the schedule regenerating a voided month by itself) and not C (leave it to a manual journal entry, which would miss the vehicle's cost centre and the cost-per-vehicle report).
- **Benchmark:** none of Odoo, Zoho, QuickBooks or Oracle regenerates a cancelled recurring charge automatically (Oracle Lease Accounting says so explicitly: a cancelled recurring transaction is replaced only by a new manual one; Zoho does not make bills for past dates). The ones that cover it do it by hand: QuickBooks «Use template», Zoho ERP's manual child bill from the recurring profile, CourtReserve's «Regenerate» on a voided invoice.
- **Shape:** migration 0165 — one live (draft / posted) month per contract and due date instead of one month ever; `replaces_charge_id`, each month replaced at most once. The schedule's own rule is unchanged (it never makes a month that exists in any state).

## 2026-12-01: Light fleet part 3 (0162 rent + cost per vehicle, 0163 trips) — decided by Claude within the agreed design, CONFIRMED by the owner 2026-12-02
- **Owner's confirmation (2026-12-02), after a benchmark:** keep all three as built. Odoo Fleet (a contract on the vehicle with a recurring cost frequency, costs made by a scheduled job) and Fleetio (lease terms on the vehicle generate the payments, editable only at the source) work like our rent contract; neither prorates (Zoho prorates only in Zoho Billing subscriptions), and our due day is the start day so only the return month can be partial — the reviewer edits it. ERPNext's Delivery Trip (built from delivery notes, a «visited» flag per stop, a fully delivered note kept off other trips) and Odoo's dispatch batches (one batch per order, per vehicle) match the trip rules. Not taken now (optional later): a day-prorated suggestion on the last month at the return, and a «back to the warehouse» shortcut on a note marked returned.
- **Rent mechanism (decided by Claude, flag for the owner):** the agreed design says "a rent contract driving a recurring entry, draft for review by default". Built as fleet rent months (RT-) made by the fleet's own hourly schedule from the contract and posted through the part-2 `fleet.cost.posted` / `.voided` events (Dr «إيجارات» 522 on the vehicle's cost centre and branch / Cr AP naming the lessor), **not** as a row in Accounting's recurring-entry templates, because: Fleet must never write Accounting's tables or call it (CLAUDE.md §2.6); a manual recurring entry carries no branch; "amount changed from a given month" and "paused without catching up" can't be one template; and a wrong month is voided by mirror like every other fleet cost. The owner's flags map one to one: active / paused, end date (ended on the return), auto-post (default off = a draft each month).
- **Proration (owner, 2026-12-02): no automatic proration;** the reviewer edits the draft month's amount by hand.
- **Trips — rules decided by Claude inside the design (flag for the owner):** only **confirmed** delivery notes load (the goods have left the warehouse); only notes from a warehouse of the vehicle's branch; notes are loaded / unloaded only while the trip is planned; the trip can't come back while a note is still pending; a trip is cancelled only while planned; a note that came back (returned) may go out on another trip, a delivered one may not; marking moves no stock and no money (goods brought back go through a sales return as today). A driver holding only `fleet.trips.drive` sees and drives only the trips where he is the driver (his employee's login); any fleet key can print a manifest.
- **Cost per vehicle:** read from the posted ledger by each vehicle's cost centre (needs Accounting), not from the fleet documents, so manual entries and depreciation on the cost centre count too.

## 2026-11-30: Light fleet part 2 (0161) — the money side
- **Accounts** (owner's pick, recommended): three new accounts under the operating expenses — 5296 «وقود ومحروقات السيارات», 5297 «صيانة وإصلاح السيارات», 5298 «رخص وتأمين السيارات» — each with a treasury expense item; the fleet settings choose the item per kind of cost (changeable). Every line carries the vehicle's cost centre. Not chosen: one «مصروفات السيارات» account, or 529 miscellaneous.
- **Decided by Claude within the agreed design:** the station card's matching is a station bill (SB-) grouping chosen open on-account fill-ups of one station and period, with the station's invoice number; its printed total, when entered, must equal the fill-ups exactly (no difference line). On-account needs Accounting (the supplier's balance lives only in the ledger). A billed fill-up is voided only through its bill; a voided bill frees its fill-ups. A renewal's payment is entered with the row and locked, undone by voiding the payment. A driver holding only `fleet.fuel.record` records fuel for the vehicle he currently drives, from his own custody or on a station's account; voiding stays with `fleet.services.manage`. Automatic journal lines now keep the party their listener names (needed for the station's payables line).

## 2026-11-30: Light fleet (roadmap item 4) — design agreed, not built yet
- **Benchmarked:** Odoo Fleet (core: vehicle file with plate / driver / assignment date, contracts with an end-date alert N days before, a services log with odometer / vendor / cost / stages, an odometer log, cost per vehicle split contracts vs services; fuel log and km-per-litre only in third-party apps); Daftra (no fleet module found, only car-rental and car-workshop verticals); Qoyod (a vehicle is a fixed asset linked to its purchase invoice, moved between locations / employees; no fuel or maintenance log found); Wafeq (fleet = cost centres on invoices and expenses; the fixed asset carries a cost centre and its cost is posted by the bill). Ubaa joins both: Odoo's file / renewals / services, plus accounting through cost centre, custody and fixed assets, plus trips.
- **Shape (proposed by Claude, not objected to):** an activity switch «الأسطول» (`fleet`, plan-exempt, off by default), PlanFeatureGuard on every fleet endpoint, `fleet.*` permissions with `<Can>`. Money only moves through existing documents (treasury expense vouchers → `treasury.voucher.posted` outbox, fixed assets, recurring entries, purchase invoices), so no new entry types or events. Each vehicle gets its own auto-created cost centre, carried by every fleet document. The vehicle file: plate, type / make / model / chassis, branch, status, owned (linked to a fixed asset made from the vehicle) or rented, an optional link to a van warehouse, the odometer, driver history, renewals (traffic licence, insurance, inspection, driver's licence) with expiry and remind-before days, service types and plans (every X km and / or Y months), the maintenance log paid by an expense voucher (cash / custody) or a supplier purchase invoice (needs a cost centre on purchase invoice lines, a small general addition). Alerts are a live computed panel plus a menu badge (no notification system exists; email later). Reports: cost per vehicle and per km, fuel consumption, maintenance history, expiring documents.
- **Two deliveries** (owner's pick, recommended): (1) the vehicle file, renewals, drivers, maintenance with reminders, fuel, cost per vehicle, the rent contract; (2) trips.
- **The driver is his own employee, often not the rep** (owner): the driver is set on the vehicle (with history) and on each trip; the rep stays linked to the van warehouse as today. A van can have a driver other than its rep.
- **Fuel: a fuel log that makes the voucher** (owner's pick after the benchmark): litres, amount, odometer, station; it creates and posts an expense voucher from the driver's custody or any treasury, on the fuel expense category and the vehicle's cost centre; km per litre. Benchmark given: Odoo has no core fuel log, Qoyod / Wafeq use a plain expense voucher with a cost centre, Daftra nothing found.
- **Fuel on account at a station («كارت المحطة») in delivery 1** (owner's pick, against the recommendation of later): a fill-up can be marked on account of a station (a supplier) instead of paid from a treasury; the station's monthly invoice is matched against those fill-ups. The exact matching / posting is to be detailed at build time.
- **Rented vehicle: a rent contract driving a recurring entry, draft for review by default** (owner's pick, recommended): amount, start, end; monthly Dr rent expense (vehicle cost centre) / Cr the lessor as a supplier, paid by the normal supplier payment. The owner asked for flexibility: the contract can be paused and resumed, its amount changed from a given month, ended when the vehicle is returned, and switched between draft-for-review and auto-post (the existing recurring-entry active / end date / auto_post flags).
- **Trips: a vehicle movement log with optional deliveries** (owner's pick, recommended): vehicle, driver, helper, optional rep, time and odometer out / in, route or area, purpose; when the deliveries switch is on, delivery notes can be attached and a manifest printed, each marked delivered / returned. No cash collection on the trip (collection stays on receipts / «collect now»).
- **Left for later:** email reminders, collection by the driver with a trip cash settlement, GPS / live map (stage B reps app).
- **Full scope confirmed** (owner, same day, after Claude suggested trimming the station card and trips): the whole fleet is built with all its details, since Alomda needs all of it; a long, thorough testing period of every kind follows before go-live.

## 2026-11-30: The rep's settlement (van part 3, 0159) — owner's picks
- **Who counts / approves** (recommended): the rep counts his own van's settlement or a supervisor any van's; only a supervisor approves or voids, and a rep never approves his own settlement even holding the key. Keys: `inventory.van.use` (own van), `inventory.van_settlements.manage`, `inventory.van_settlements.approve`.
- **Stock shortage as an expense** (recommended): a new stock-adjustment reason «عجز عربيات المناديب» on the default inventory-differences account, changeable from the adjustment reasons; a surplus goes to the same reason.
- **Where the handed-over cash goes** (recommended): the default cash box of the van's branch, changeable at approval (a treasury transfer in effect: out of the rep's box, into that box).
- **The loan** (recommended): one loan for the cash + stock shortage charged to the rep, installments chosen at approval (default one, from the next month), deducted from salary.
- **Decided by Claude within the design:** «paid» (the rep pays the shortage in cash now, into the hand-over box) is offered for employees too, not only agents; the damaged location is always unloaded; a settlement loan has no treasury and is voided only through the settlement; the review part (credit sales, returns) is computed live, not stored. «Customers visited» is left out (no visit tracking exists yet).

## 2026-11-30: The rep's van as a warehouse (design agreed; parts 1–3 built 2026-11-30)
- **Benchmarked:** Odoo (no van sales in core; third-party Van Sales POS apps use a load / unload operation per session, one open load at a time, a supervisor validates the pre-filled unload; OCA `fieldservice_route_stock` counts the vehicle at day's end and books a difference as a liability on the driver); Daftra (stock per warehouse or per employee, warehouse permissions, no settlement); Qoyod (reps tracked by a field or a cost centre, the rep's report reconciles issued goods ↔ sales ↔ cash, a break shows as a custody shortage; no van warehouse); Wafeq (multi-warehouse only); dedicated van-sales / DSD apps (load request capped by stock and credit, end-of-day count of stock and cash, saleable vs damaged returns, variances to the back office).
- **The van is its own warehouse** (owner's pick, recommended): a warehouse of kind «van» linked to a sales rep and a branch, with its own balance, reports and counts; the rep sells only from it.
- **Unsold stock at day's end: a company setting** (owner's pick, recommended): stays on the van with periodic counts by default; «unload every day» can be switched on.
- **Loading: request → dispatch → receipt** (owner's pick, recommended): the rep requests, the storekeeper edits and dispatches (the existing transfer cycle with in-transit), the rep confirms receipt.
- **Shortage (stock or cash): chosen at approval** (owner's pick, recommended): a receivable on the rep (convertible to a salary-deducted loan, like custody) by default, or a shortage expense.
- **The rep's settlement (VS-), detailed 2026-11-30:** per rep, from the last approved settlement to the count time. (a) Stock per item / lot: opening + loaded + saleable returns − sold − damaged moved = expected, vs counted, the difference, and what is unloaded (a van → warehouse transfer on the existing cycle, received by the storekeeper; everything when «unload every day» is on). (b) Cash, from the rep's custody treasury: opening + cash collections − custody expenses − earlier hand-overs = expected, vs counted, handed over now (a treasury transfer to the main box made by the settlement) and the difference; cheques listed and handed over by count. (c) For review only: credit invoices per customer, returns, customers visited.
- **Entries at approval:** cash shortage on the rep → the existing custody-to-loan (Dr employee advances / Cr custody); cash shortage as expense → Dr cash over / short (56) / Cr custody; cash surplus → Dr custody / Cr 56. Stock shortage on the rep → new: Dr employee advances / Cr inventory, as a loan with installments; stock shortage as expense → the existing `adjustment_loss` on a «van shortage» reason account; stock surplus → `adjustment_gain`.
- **Stock shortage charged to the rep: at cost or at selling price, a company setting** (owner's pick). At selling price the difference over cost goes to other income.
- **Collections go to the rep's custody; the rep records them himself, and the invoice gets «collect now»** (owner's pick, recommended, like Odoo's van-sales sessions and the DSD apps): cash in full or part, or a cheque, the rest on account, making the receipt in the same step; useful for any cash invoice, not only reps. Benchmark: Odoo van-sales apps and DSD apps take payment with the invoice and count cash at session close; Qoyod reconciles by report and shows the gap as a custody shortage.
- **An outside agent (rep not linked to an employee):** charging a shortage to the rep needs an employee link; an agent pays the shortage in cash in the same settlement, or it is booked as an expense (owner's pick, recommended). No new accounts.
- **Selling during a settlement: allowed, by the count snapshot** (owner's pick, recommended); later movements fall into the next period, like the existing stock counts.
- **Decided by Claude within the approved design:** each van has a main location and a «damaged» location (as #88); damaged stock is unloaded at the settlement. With «unload every day» on, a new load is refused while the previous day's settlement is not approved (like Odoo's one open load). Payments on van invoices default to the van rep's custody, whoever enters them. An approved settlement is voided by mirror entries under the usual correction model, refused once a loan installment from it was deducted or its unload was received. Part 2 (built 2026-11-30): a direct invoice from a van is an on-the-spot sale like POS, made even when sales orders / deliveries are switched on (Alomda will run them on); «collect now» works on any invoice, its receipt is posted in the same transaction as the invoice, and only the unpaid rest is checked against the credit limit; a van sale's cash with no box named goes to the van rep's personal default box, refused if he has none (never silently to a branch box).

## 2026-12-01: Precious metals for a gold / silver and accessories shop (design agreed, not built)
- **The prospect:** a large shop selling imitation ("Chinese") gold and accessories, plus silver and possibly real gold by the gram; one or two users; not obliged to issue e-invoices. Everything else it needs (POS, variants, barcode labels, purchases, stock) exists; the activity switches keep its menu short.
- **Benchmarked:** Odoo has no built-in jewellery pricing; third-party apps (SCS POS gold billing, SDM / EG / RG jewellery management, Gold Shop Management) all price a piece as weight × the day's rate for its purity + a making charge (per gram, flat or %), keep a daily gold rate, and take old gold in trade at the day's buy rate netted on the receipt. Egyptian shops quote the 21k gram price plus workmanship (مصنعية) and stamp duty.
- **Pricing: each piece by its own weight** (owner's pick, recommended): a serial-tracked piece with its weight and karat on its label; price at sale = weight × the day's sell price of its karat + workmanship (per gram or fixed per piece); stock counted in pieces and grams.
- **Daily price: entered by hand each morning** (owner's pick, recommended): sell and buy price per metal / karat (silver 925, gold 18 / 21 / 24), with a history; no online feed (works offline on desktop).
- **Old gold / silver bought from customers (كسر / بدل): yes, in POS** (owner's pick, recommended): weighed by karat at the day's buy price, netted against the sale or paid out in cash, into a scrap stock in grams per karat, later sold to a workshop or refinery.
- **Order: Alomda's work first** (owner's pick, "the rep's van first"; the van warehouse itself was already built 2026-11-30, 0158 / 0159, so this means after Alomda's remaining items). Built as its own activity switch «المعادن الثمينة». Still to detail at build time: stamp duty, the scrap stock's cost and its sale, the accounting of metal held.

## 2026-11-29: Reps' commissions (0157)
- **Benchmarked:** Odoo (commission plans by achievement or target, levels on target achievement, monthly / quarterly / yearly, per salesperson or team); Daftra (commission rules fixed or tiered, by sales value or units, one rule per employee, commissions moved to the payslip on approval); Qoyod and Wafeq (no automatic commission: reps tracked by a field or a cost centre, the commission worked out by hand and added to payroll).
- **Basis: chosen per plan** (owner's pick, recommended): invoiced net of returns (default) or collected. Collected counts the month's posted receipts allocated to the rep's invoices, their pre-tax share; a receipt voided / bounced before approval stops counting, after approval it is not clawed back. A later return lowers the month it happens in.
- **Plan shape: fixed or tiers on the monthly target** (owner's pick, recommended), like Odoo / Daftra; one plan per rep; a fixed plan shows the target for tracking only.
- **Tier rate on the whole amount** (owner's pick, recommended), like Odoo's levels — not progressive slabs.
- **Monthly sheet → approval → entry → payroll or treasury** (owner's pick, recommended): Dr commission expense / Cr commissions payable on the month's last day; employee reps (HR on) through the payslip (Dr commissions payable), outside agents paid from a treasury; voiding mirrors the entry.
- **Decided by Claude within the approved design:** amounts in the company currency only (foreign-currency documents left out, as in the sales analysis); a hand adjustment needs a reason and the total never goes below zero; a negative base (returns above sales) earns nothing; tiered plan without a target pays nothing and says so; a commission arriving after the employee's month is posted goes to the first open payroll month; a sheet with a paid line or a payroll-held line cannot be voided; the old `commission_percentage` is dropped (no live customers); the accountant role template gets view + manage, approval stays with the owner / manager.

## 2026-11-29: Cheque corrections (#46)
- **Undo a collection / clearing: with a reason and a mirror entry** (owner's pick, recommended), like Odoo's void / reverse of a check entry. Refused once the bank line is reconciled.
- **A bounced received cheque: re-present** (owner's pick). Handing it back to the customer was not chosen; a bank charge on bounce is a separate design if wanted.
- **Issued cheques: bounce + undo clearing** (recommended); a bounce reopens the invoices and the supplier is owed again — pay with a new payment.
- **Cheque number / bank / due date editable while in hand or outstanding, audited** (recommended); amounts and parties stay locked (void + new document).
- Built on a cheque history (`cheque_events`, Qoyod-style cheque log): each step shows in the bank statement and party statement on its own date. A bounce now also takes back the receipt's settlement discount (before, the statement kept it while the invoice reopened in full).
- #74 confirmed done with #59 / #83, no new work.

## 2026-11-29: Treasury access and branches (#97, #101, #102, #103, #104)
- **Per-user treasury access: deposit / withdraw per treasury** (owner's pick, recommended), like Daftra (Deposit / Withdraw permissions on each treasury) and Qoyod (per user, the accounts to pay from / collect into). No rows = every treasury of the user's branches; Owner never limited.
- **Default box: per branch + per user** (recommended): one default per branch, kind and currency, and an optional personal default (a rep's custody, a shop's drawer). Order: the user's default → the document branch's default → the main branch's.
- **Cash to HQ: a direct transfer now** (recommended), as in Daftra and Wafeq; any company treasury is a destination and the receiving branch sees the transfer. The in-transit step with a receipt confirmation stays with #109 (wave B).
- **POS «فكة من خزينة»: permission + supervisor** (recommended): only from a treasury of the shift's branch, always with a supervisor's approval, and the approver must hold the withdraw right on that treasury.
- #103 finished as a plain branch check on the received-cheque actions by id (no design choice needed).

## 2026-11-29: Damaged and expired customer returns (#88)
- **Condition per line:** sellable / damaged / expired (owner's pick, recommended). Sellable goods go back to sellable stock.
- **Damaged / expired: both ways, chosen per line** (owner's pick after the benchmark): to the warehouse's «تالف ومنتهي» location, still stock at its cost and never sold from, like Odoo (returns into another internal location; scrap is a later step); or written off at once, like Zoho / Qoyod (credit-only items that never re-enter stock).
- **Back to the supplier from the damaged location: yes, in #88** (recommended; Odoo returns to the vendor from any internal location). Matters for a sweets distributor: makers take expired goods back.
- Not done: an expired lot does not pre-select «منتهي» on the return page yet; the damaged location is written off through a normal stock adjustment from that location.

## 2026-11-29: FEFO lots written on the delivery (#85)
- **When:** at confirmation, in the same transaction (owner's pick, the recommended option): the delivery says exactly which lots left and Inventory takes those — like Odoo, whose FEFO reservation puts the lots on the delivery order. Not written back later.
- **Old deliveries: not back-filled.** The owner chose a back-fill, then noted no customer runs on real data yet (Alomda is not live), so it was dropped as an unneeded step.
- **Sales invoice print:** lots and expiry under each line when the new setting «إظهار الدفعات وتاريخ الانتهاء على فاتورة البيع» is on (off by default) — from the invoice's own delivery, else the order's confirmed deliveries.
- **No live customers yet (owner, 2026-11-29):** nobody uses Ubaa on real data, so back-fills and old-data compatibility are skipped until a customer goes live.

## 2026-11-29: Flexible purchase returns (#72)
- **Source: supplier + warehouse, spread automatically** (owner's pick, the recommended option). The user picks items and quantities; each is spread over that supplier's confirmed receipts in that warehouse, newest first. «مرتجع» on a posted purchase invoice opens a return of that invoice's goods only, its lines filled in; a receipt still narrows a return to its goods. Benchmarked: Qoyod / Wafeq return by supplier + item (or from the bill); Odoo returns from the receipt.
- **Lots: picked by hand, with a smart default** (recommended). Each line can name lots / serials from those in stock in the warehouse, expired ones included (they go back to the supplier); left empty, Inventory takes that receipt's own lots first, then FEFO. Serial-tracked items must name their serials.
- **Drafts: like #73** (recommended). A draft return is edited whole (PATCH, audited) and takes its official number at confirmation, so a deleted draft leaves no gap.
- **Accounting unchanged:** each return line still points at one receipt line, so the debit note (invoiced part, at each invoice's own price) and the GRNI value of the uninvoiced part work as before.
- **Tested in every module combination** (owner's question 2026-11-29): purchase orders on / off × goods receipts on / off, for #72 and for #73.

## 2026-11-28: Editing draft purchase invoices, numbers at posting (#73)
- **Decided by Claude while the owner was away (each point the recommended option); approved by the owner the same day.**
- **Numbering: the official number at posting**, like Odoo (a bill is "Draft" until posted, then BILL/…). A draft carries a temporary reference `DRAFT-000123` (shown «مسودة 123»). Posted invoices are never deleted (voided, #69), so the series has no gaps. Drafts made before 0152 keep the number they already have. Benchmarked: Qoyod / Wafeq / Daftra edit drafts freely and lock approved bills; Qoyod / Wafeq let you type the bill number by hand, we keep it automatic.
- **What a draft edit covers:** everything create takes — supplier (direct invoice), dates, supplier number, warehouse, prices-include-tax, lines, line and document discounts, taxes, lots, notes, custom fields. An invoice of a real purchase order stays on that order (delete and re-invoice to move it).
- **Direct invoices (Alomda):** the hidden order and the draft receipt are rewritten in place, keeping their PO / GRN numbers; nothing new is numbered on an edit.
- **Audit:** each edit is one `updated` entry with the header fields and lines that changed (from → to).
- **Left for later:** a posted invoice is still corrected by voiding it (#69), not by "reset to draft" (Odoo / Wafeq allow that). Sales invoices still take their number at creation — the same change could be made there.

## 2026-11-28: Purchase discounts (#71)
- **Where:** on the purchase order **and** the purchase invoice, line and document level, percentage or fixed (like Odoo / Daftra; Wafeq only does line %). The invoice takes the order's discounts by default and can differ, as the supplier's invoice may.
- **Accounting:** a trade discount lowers the goods' cost (IAS 2), so no separate account: stock, GRNI and price differences use the net. Benchmarked: Qoyod / Wafeq book an invoice-total discount to «خصم مكتسب» instead; we keep that account for the early-payment discount.
- **Early-payment discount on supplier payments: yes**, like the customer side (0135): Dr AP / Cr «خصم مكتسب».

## 2026-11-28: Large data (#59, #60, #82, #83)
- **Stored totals, like Odoo's amount_total.** Postgres triggers keep them from the lines, so they can't drift. The open balance is still computed live from allocations, never stored. An integrity-page check compares the stored totals with the lines.
- **Lists:** all documents, newest first, 50 a page. Filters for date, status, branch, customer and rep, number search, totals for the whole filtered result, and an Excel export of it. Nothing hidden by a default date.
- **Scope:** every large list plus server-side customer / supplier pickers, in three phases.

## 2026-11-28: Audit trail (#58)
- **Depth:** like Odoo field tracking: each changed field, from → to, with references named as they were at the time (the rep, the group, the account…). Child rows (price-list items, installments, allocations, payroll lines, unit prices, barcodes) are recorded as added / removed / changed. A creation keeps the new record's fields, a deletion the deleted record's fields; an edit that changed nothing records nothing.
- **Coverage:** every write route of the API. A test fails on any new route that is neither audited nor exempted with a reason.
  - Master data and settings are compared field by field.
  - Documents keep their lifecycle events (created / posted / cancelled…); posted documents can't be edited, only corrected by reversal.
  - Roles record the permissions granted and revoked; users record each changed field.
- **Append-only:** a database trigger refuses UPDATE / DELETE / TRUNCATE on the audit log.
- **Competitors:**
  - Odoo: `tracking=True` fields in the chatter, old → new.
  - Wafeq: an audit-trail report of financial changes (add / edit / delete, user, source).
  - Qoyod: a user-activity report that its own help says misses chart-of-accounts edits.
  - Daftra: a per-client activity log.
- **Known limits:** draft-document edits show "edited" without field details. The audit row is written right after the change (Event Bus), not in the same transaction.

## 2026-11-28: Sales role separation and reps' own records (#57, #61)
- **#57, `sales.post` split in four** (every role that had it keeps all four):
  - `sales.orders.confirm`: rep / sales supervisor;
  - `sales.deliveries.confirm`: storekeeper;
  - `sales.invoices.post`: invoices, returns, credit notes, opening balances, channel settlements (accountant);
  - `sales.payments.post`: receipts, allocation, refunds, cheque collect / bounce (collector).
- **Storekeeper view:** `sales.deliveries.view` shows delivery notes only (items, quantities, order number and customer name), with no invoices, prices or balances.
- **#61, Odoo-style `sales.view_all`:** a user who does sales work without it sees only their own records:
  - the customers of the sales rep linked to their user;
  - documents on their rep, plus documents of their customers (collection follows the customer);
  - with no linked rep, nothing.
  - Every existing role with a sales or POS key got it. Owner is never limited.
- **The rep's customers only:** the customer list, statements and balances are limited too. New customers and documents go on the rep's own rep; moving one to another rep is refused, and so is a bulk customer import.
- **New role templates:** «مندوب (سجلاته بس)» without `view_all`, «محصّل» (receipts only). The storekeeper template gained the delivery keys.
- **Competitors:**
  - Odoo: Sales "User: Own Documents Only / All Documents" record rules; billing and inventory are separate groups.
  - Daftra: per-document "own / all" permissions.
  - Qoyod: visibility by location (branch) and per-action permissions; no own-records rule found.
- **Known limit:** lists are still trimmed after the query, like branches; #59 moves both into SQL.

## 2026-11-24: HR reversals (#17, #18)
- **Order of undoing:** Zoho's guarded order, with reversing documents instead of deletes:
  1. Void the salary payment.
  2. Then reverse the run.
  3. A loan payout is voided only after its repayments are voided.
- **After a run is reversed, a corrected draft opens automatically:** same month and scope, carrying the replaced amounts and hand adjustments.
- **Scope:** the whole run only. A per-employee correction comes later, as an off-cycle / correction run.
- **Reversal date:** defaults to the run month's last day (same P&L month). If that period is closed, the user picks a date in an open period.
- **#18 goes in the same delivery:** posting recalculates first and refuses a stale draft; no bonus or penalty for a posted month.
- **Settlement trace:** every installment payment records its source (payroll line or repayment). Existing data is backfilled by replaying the original allocation rule.
- **Competitors:**
  - Odoo has a payslip "Refund"; cancelling done payslips needs third-party apps.
  - Zoho: delete payment → reject approval → edit / delete the run; a loan with pay-run deductions can't be deleted.
  - Qoyod: a loan repaid in cash before the run isn't deducted.

## 2026-11-24: Cancel a posted purchase invoice (#69)
- A «إلغاء الفاتورة» button creates and confirms a **full purchase return** of the invoice's own receipt; the return's automatic debit note cancels the payable.
- Only for unpaid, direct invoices with their stock still on hand.
- Competitors:
  - Odoo resets an unpaid bill to draft, and the receipt is returned by hand.
  - Wafeq voids with an automatic debit note.
  - Qoyod deletes simple invoices only.

## 2026-11-23: Platform direction and corrections
- **Goal:** a platform for large companies, a top competitor, **not a one-client system**. Every financial flow is benchmarked.
- **Corrections design (#86, #87, #69, #70):** no posted document is deleted.
  - Void with a required reason and a date, plus a mirror entry.
  - A financial credit / debit note for discounts, price differences, damage and write-offs without a return.
- **Financial notes are platform-grade:**
  - reasons, taxes, allocation to invoices, unallocated credit;
  - their own lists merged with the return notes;
  - voids.
- **POS findings are postponed** while the client doesn't use POS. Cheque findings stay open, because cheques are on.
- **Custody:** today a custody is a treasury. Later, Odoo's request / approval and expense-report flow is layered on top, without replacing the treasury. Reference: OCA `hr_expense_advance_clearing`.

## 2026-11-22: Way of working
- **No parallel agents and no workflows**, to save tokens. Work solo, step by step.

## 2026-11-20: Accounting phase decisions
- **Permissions in 4 levels:** `accounting.view` (reports) / `manage` (entries) / `approve` / `periods` (close / reopen, years, mappings). Every existing `manage` holder got all four.
- **Category accounts:** revenue / COGS / inventory per product category. A subcategory inherits from its parent; otherwise the default mapping applies (as in Odoo).
- **Custody (عُهد):** a treasury of kind `custody` linked to an employee, on an asset account «عهد الموظفين».
  - Funding is a transfer; settlement is expense vouchers with receipts; the remainder is returned or deducted from salary.
  - Controls: a limit, a settlement deadline, one open custody at a time (unless it is a standing float), an optional cost centre. (Qoyod / Daftra book it the same way.)
- **Discounts:**
  - The trade discount stays booked net (IFRS 15 / EAS 48, as Qoyod does).
  - An optional setting shows it gross in «خصم مسموح به».
  - New: a settlement discount at receipt.
  - The mirror «خصم مكتسب» on the purchase side.
- **Deduction components can carry a liability account** (social insurance). The employer share comes later.
- **Alomda delivery plan:**
  - Two stages (A web, B mobile).
  - **Manufacturing dropped for now.**
  - **Production hosting on Tcronix's server**: the client pays, the code never reaches the client, daily backups.
  - Simulate and stress-test the whole program on a separate staging server, never the shared Makki server.
- **Gap audit:** all 111 findings are to be handled, in waves A / B / C.
- **Later:** a formal competitor benchmark matrix per module, and client onboarding safeguards (a signed settings record, a 1–2 week parallel run, a joint first month-end).

## 2026-11-18
- **Branches as a dimension:**
  - One company, one chart of accounts, shared master data.
  - A user with no branch rows sees all branches; an Owner is never limited.
  - Per-branch P&L, cash and stock in v1; a per-branch balance sheet is deferred.
  - Customer and supplier statements show the full balance to branch users.
  - Company-wide reports are only for unrestricted users.
  - Shops with different partners may become separate tenants later (asked the client).
- **Stock movement business date (option A):**
  - `movement_date` drives the reports.
  - Weighted-average cost keeps recording order, so posted entries never change by themselves.
  - No stock document inside a closed period.
  - A warning on back-dated purchases or receipts.
  - Odoo blocks back-dated moves; Zoho re-costs retroactively, which users complain about.
- **Journal-line parties:** manual lines on control accounts **must** name the party; treasury accounts take a line only with the treasury picked. Integrity page built.
- **Menus:** cheques and bank reconciliation moved under Treasury. Optional rep ↔ employee link (0131).
- **Pre-go-live testing is a mandatory gate:**
  - security review;
  - scans (`pnpm audit`, Semgrep / CodeQL, isolation tests);
  - OWASP ZAP on staging;
  - k6 load / stress / soak on a separate staging server;
  - a joint browser pass;
  - an HR real-month test;
  - an upgrade rehearsal, backups and restore drill, monitoring;
  - ideally an external pen test.
- **Quote TC-2026-001 for Alomda:** 150,000 EGP + 30,000 EGP yearly maintenance. Details in [01](01-product-clients-commercial.md).
- **Demo server:** `ubaa.tcronix.com` on the shared Contabo VPS, behind the host nginx; API `TZ=Africa/Cairo`.

## 2026-11-17
- **Brand:** the name **Ubaa** and the "D2" logo (rounded hexagon ribbon), navy / blue / orange, the Cairo font.
  - The desktop install / data paths keep "ERP Platform" for in-place upgrades.
  - Lesson: agree before designing.
- **Alomda demo:** about 60 real products, the company «العمدة», only what is built is shown, data created through the API by a seed command.

## 2026-11-11: HR module
- Phase-1 scope approved.
- The day-rate basis is a tenant setting (÷30 default / ÷26 / actual working days).
- Lateness / absence deductions are **suggestions** HR accepts or edits.
- An HR-only tenant gets a simplified treasury, so salaries and loans always go through a cash / bank account.
- HR is a plan module, **off by default**, so the clothing customer sees no change.

## Standing rules, set earlier and still binding
- Act like a big software company: work module by module, find problems, benchmark against Odoo / Daftra / Qoyod / Wafeq, add what's missing, improve UI and UX, review your own work.
- Generic and data-driven features only. Business-specific behaviour is an on/off activity switch.
- Shared code lives in central places, with no duplication. Any new dependency must be justified.
- The owner commits and pushes. No destructive operations without approval. Keep token use low.
- Open decisions are not for Claude to take: allowing a bank overdraft; hosting for other clients; renaming the desktop folders; ETA signing strategy and credentials.
