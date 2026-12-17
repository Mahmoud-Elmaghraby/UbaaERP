# 06: Gap tracker: the pre-go-live audit (111 findings)

The audit ran on 2026-11-20 across 8 module areas, for the Alomda go-live. The user wants **all 111 findings handled**. Each finding in the original audit also recorded evidence (file and line references) and an effort estimate; those are not copied here.

## Waves and summary
**Waves:**
- **A:** before go-live (critical and high).
- **B:** the first 2 weeks after go-live (medium).
- **C:** later (low).

**Summary (2026-12-18, after #94, #93, #35, #90, #92, #95, and closing #39 #52 #66 #67 #75 #78 #81 #107 on review):**

| Status | Count |
|---|---|
| Done | 70 |
| Partly done | 1 (#19) |
| Postponed, POS not used yet (user, 2026-11-23) | 9 |
| Open | 31 |

**How to work an item:**
1. Benchmark against competitors.
2. Discuss the design (for financial flows and big changes).
3. Build it, with unit + integration tests and a harness E2E.
4. Deliver it to the PC.
5. Update this file.

## Findings
| # | Module | Sev | Wave | Finding | Status |
|---|---|---|---|---|---|
| 1 | Accounting | high | A | Back-dated documents post into closed periods, and their GL entry then fails | **done** `ea26a6b` |
| 2 | Accounting | high | A | One `accounting.manage` permission covers everything | **done** 0137 |
| 3 | Accounting | high | A | Journal entries list has no paging or server search | **done** |
| 4 | Accounting | high | A | GL shows '—' as the description of auto lines | **done** |
| 5 | Accounting | med | B | Auto entries can be reversed by hand | **done** |
| 6 | Accounting | med | B | Trial balance has no opening / movement / closing, levels or branch | **done** |
| 7 | Accounting | med | B | No gross profit on the income statement | **done** 0133 |
| 8 | Accounting | med | B | Period close doesn't check drafts or failed events | **done** |
| 9 | Accounting | med | B | Deactivating a mapped account breaks posting | **done** |
| 10 | Accounting | med | B | No journal-entry print | **done** |
| 11 | Accounting | med | B | GL limited to one leaf account, no filters | **done** |
| 12 | Accounting | low | C | Depreciation job stops on one failing month | **done** 0134 |
| 13 | Accounting | low | C | Bank import: no duplicate or amount checks | **done** |
| 14 | Accounting | low | C | No bulk post / approve of auto entries | **done** |
| 15 | HR | crit | A | Fingerprint import over the 100 kb body limit | **done** `cf78377` |
| 16 | HR | high | A | Rebuild marks non-fingerprint staff absent | **done** 0140 |
| 17 | HR | high | A | No reversal of payroll run / payment / loan payout / repayment | **done** 0145 `c002f50` |
| 18 | HR | high | A | Bonuses / penalties lost or paid twice; stale draft posted | **done** `c002f50` |
| 19 | HR | med | B | Deductions netted into expense; no liability account; no employer share | **partly done**: liability account 0139; employer share open |
| 20 | HR | med | B | No final settlement when an employee leaves | open |
| 21 | HR | med | B | Posted months not locked for leaves and attendance | open |
| 22 | HR | med | B | No Excel import of employees and salaries | open |
| 23 | HR | med | B | Overtime paid automatically, no approval or weekend rate | open |
| 24 | HR | med | B | Payroll post doesn't check the salary accounts | **done** |
| 25 | HR | med | B | Missing HR reports (pay / loan statement, summary, bulk payslips) | open |
| 26 | HR | low | C | HR screens ignore branch access | open |
| 27 | HR | low | C | Deductions total wrong when a line has a manual adjustment | open |
| 28 | Inventory | crit | A | Stocktake posts against live quantity, not the snapshot | **done** |
| 29 | Inventory | high | A | DEFAULT location can be renamed or deleted | **done** |
| 30 | Inventory | high | A | Transfer FEFO picks expired lots | **done** |
| 31 | Inventory | high | A | Branch bypass on manual movements / legacy transfer | **done** (2026-11-28: `BranchAccessInterceptor` checks `locationId` / `fromLocationId`, `stock/levels/:id`, `warehouses/locations/:id`; legacy `POST /stock/transfers` removed) |
| 32 | Inventory | high | A | Race between the delivery pre-check and the async stock listener | **done** |
| 33 | Inventory | high | A | Product import can't create pack units | **done** |
| 34 | Inventory | med | B | Counts and opening balances in base units only | open |
| 35 | Inventory | med | B | No stock reservation / available-to-promise | **done** 2026-12-17 with #93 (0173): `GET /stock/availability` (on hand / about to leave / reserved / available per warehouse) and reserved / available-to-sell columns on the stock levels list |
| 36 | Inventory | med | B | Reorder points one at a time; no min/max or replenishment | open |
| 37 | Inventory | med | B | Shop users can't request a transfer from the main warehouse | open |
| 38 | Inventory | med | B | An existing lot with a different expiry is silently accepted | open |
| 39 | Inventory | med | B | Catalogue endpoints unpaginated | **done** (closed 2026-12-18 on review): products are server-paged since gap #59 |
| 40 | Inventory | med | B | No near-expiry / low-stock alerts; expiry report has no export | open |
| 41 | Inventory | low | C | Quantity tolerance mismatch; lot levels not rounded | open |
| 42 | POS/Cheques/Channels | crit | A | Two sales can sell the same last units | **done** |
| 43 | POS | high | A | Till skips price rules; free unit price / price list | postponed (POS) |
| 44 | POS | high | A | No sale on account / partial payment at POS | postponed (POS) |
| 45 | POS | high | A | No screen to list or force-close sessions | postponed (POS) |
| 46 | Cheques | high | A | Posted cheque can't be corrected; issued cheques have no bounce / void; bounced is a dead end | **done** 0156: received — undo a collection (back in hand, mirror entry, refused once the bank line is reconciled), re-present a bounced cheque (in hand again, the receipt counts again if its invoices are still open), edit number / bank / due date while in hand; issued — bounce (payment `bounced`, invoices reopen, supplier owed again), undo a clearing, edit details while outstanding (void before clearing was #69). `cheque_events` keeps every step; bank movements and party statements read it; each step's entry is keyed `<type>:<eventId>`. A bounce now also takes back the receipt's settlement discount |
| 47 | POS | med | B | POS cheques saved without number or due date | postponed (POS) |
| 48 | POS | med | B | Opening float not linked to the cash box | postponed (POS) |
| 49 | POS | med | B | Return at another shop puts stock back in the original shop | postponed (POS) |
| 50 | POS | med | B | POS search shows no stock or expiry | postponed (POS) |
| 51 | Cheques | med | B | No deposit step, deposit slip or cheque printing | open |
| 52 | Cheques | low | C | Cheques list and actions not branch-scoped | **done** (closed 2026-12-18 on review): covered by #103 |
| 53 | POS | low | C | Closed Z report changes later | postponed (POS) |
| 54 | Channels | low | C | Settlements deduct refunds from the wrong invoices; no reversal | open |
| 55 | POS | low | C | Any till user can take another shop's held carts | postponed (POS) |
| 56 | Platform | crit | A | Switching a module off silently drops postings | **done** |
| 57 | Platform | high | A | Sales permissions can't separate warehouse / rep / accountant / collector | **done** 0146 |
| 58 | Platform | high | A | Audit trail misses treasury, customer edits, price lists, prices | **done** 0147 |
| 59 | Platform | high | A | Branch list filter breaks past about 65k rows; lists unbounded | **done** 0149 / 0150: every large list is server-paged (newest first, 50 a page; customers / suppliers / products by name) with status tabs and counts, date / branch / customer-or-supplier filters, search (Arabic spelling folded), totals of the whole result and Excel export, scoped by branch and reps' own records in SQL: sales and purchase invoices, quotations, sales orders, deliveries, sales returns, credit notes (both kinds), receipts, cheques (both sides, with SQL cards), customers, purchase orders, goods receipts, purchase returns, debit notes (both kinds), supplier payments, requisitions, RFQs, suppliers, products. Customer / supplier pickers search the server; forms read only the chosen party. 2026-12-02 (after the two-month Alomda simulation): also treasury vouchers (the silent 1,000-row cap is gone; kind tabs, treasury / item / date filters, totals of the whole result; a branch also sees transfers into its treasuries), van settlements, van loads (a rep gets only his own van's loads, in SQL), stock transfers (in-transit tab, from / to warehouse), vehicle trips and fuel logs (unbilled tab, station / vehicle filters); the sales-return form searches confirmed deliveries on the server. Wave 2 (same day): stock movements (168k rows: the API used to stop at the newest 200; type tabs with counts, item / warehouse / date / branch, search by item or source document number; van settlement movements now show their VS- number), stock adjustments, stock counts, landed costs, audit log (total and page count), station bills, vehicle documents (expiry tabs), maintenance, rent months and contracts, the vehicle odometer log (was cut at 500), channel settlements (their unpaid-orders pick also skipped newer open invoices past 2,000), commission sheets, HR leave requests, loans and attendance; the silent caps on credit / debit notes, customer refunds, cheque due lists and pay adjustments are gone. Left: the RFQ supplier checklist still loads every supplier; lists embedded side by side share one set of URL filters (the vehicle page clears them on tab switch) |
| 60 | Platform | high | A | Home page downloads every invoice to count drafts | **done**: counts from one-row pages; low stock filtered on the server |
| 61 | Platform | high | A | No "own records only" scope for reps | **done** 0146 |
| 62 | Platform | med | B | No attachments on cheques, deliveries, receipts, vouchers, GRNs, transfers | open |
| 63 | Platform | med | B | Ctrl+K finds screens only, not records | open |
| 64 | Platform | med | B | Home lacks the distributor's work queues | open |
| 65 | Platform | med | B | Generic Arabic message for import and attachment errors | open |
| 66 | Platform | low | C | Branch check skipped when printing some documents | **done** (closed 2026-12-18 on review): unmapped print types refused for branch users (security review, bc350e4) |
| 67 | Platform | low | C | Main-branch documents with a null branch hidden from lists but open by id | **done** (closed 2026-12-18 on review): lists treat a null branch as the main branch (`branchCondition`) |
| 68 | Platform | medium | C | 2FA opt-in only, no policy for privileged roles — needed at Alomda (owner 2026-12-02); open decisions in 09 go-live gate item 9 | open |
| 69 | Purchases | high | A | Posted purchase invoices / supplier payments can't be reversed | **done** 0141 + 0144 |
| 70 | Purchases | high | A | No standalone debit note | **done** 0143 |
| 71 | Purchases | high | A | No line or header discount on POs / invoices | **done** 0151: line + document discount (% or fixed) on purchase orders and purchase invoices (an order's discounts carry to its invoice, a fixed one in proportion); the goods receipt costs at the net (IAS 2); supplier early-payment discount on payments → «خصم مكتسب» |
| 72 | Purchases | high | A | Returns only against one GRN, no lot choice, no return action on the invoice | **done** 0153: a return is by supplier + warehouse; each item is spread over that supplier's confirmed receipts, newest first (or only one invoice's / one receipt's goods); «مرتجع» on the purchase invoice fills its lines; lots / serials picked per line (serials required, expired lots allowed); drafts editable (PATCH, audited) and numbered at confirmation; e2e in all four purchase-order × goods-receipt module combinations |
| 73 | Purchases | high | A | Drafts can't be edited; deleting leaves numbering gaps | **done** 0152: `PATCH /purchase-invoices/:id` edits a draft whole (header, lines, line / document discounts, taxes, lots) on the create page (`/purchase-invoices/:id/edit`); a direct invoice's hidden order and draft receipt follow it in place with their numbers kept; field-level audit entry per edit. The official number is allocated at posting (drafts show «مسودة N»), so deleting a draft leaves no gap |
| 74 | Purchases | high | A | Invoice list has no amount / paid / outstanding / filters / export | **done** (with #59 / #83, confirmed 2026-11-29): server-paged, total and outstanding columns, «غير مسدد» tab with counts, date / branch / supplier filters, search, whole-result totals, Excel export |
| 75 | Purchases | med | B | Purchase lists unpaginated | **done** (closed 2026-12-18 on review): purchase lists server-paged since gap #59 |
| 76 | Purchases | med | B | Lot expiry optional and unvalidated on receipt | open |
| 77 | Purchases | med | B | Issued cheques: no cancel or return; endorsed cheque can't come back | open |
| 78 | Purchases | med | B | Landed costs not linked to invoice / receipt / supplier | **done** (closed 2026-12-18 on review): 0169 links a landed cost to the freight / customs bill line, so to its supplier (accounting review A2) |
| 79 | Purchases | med | B | No supplier refund receipt | open |
| 80 | Purchases | low | C | Inactive suppliers still usable | open |
| 81 | Purchases | low | C | Branch-limited users see all issued cheques | **done** (closed 2026-12-18 on review): covered by #103 |
| 82 | Sales | crit | A | Balances / aging / orders send all ids in one IN(...); break past 65,535 | **done** 0148: stored totals; balances, statements, both invoice registers and purchase balances are SQL with no id lists (array parameters where a list remains) |
| 83 | Sales | high | A | Invoice list shows only the newest 2,000; no date filter | **done**: sales and purchase invoice lists are server-paged with date / status / branch / rep filters, search, totals of the whole result, Excel export |
| 84 | Sales | high | A | Invoicing by ordered, not delivered, quantity | **done** |
| 85 | Sales | high | A | FEFO lots never written back to the delivery | **done** (no migration): a tracked line with no lots picked takes its FEFO lots when the delivery is confirmed (`StockAvailabilityChecker.planLots`, under the item locks, leaving out lots that deliveries still in the outbox will take), written on the delivery line and moved exactly by Inventory — POS and invoices that deliver included; delivery print shows lots with expiry; setting `sales.invoiceShowLots` prints them on the sales invoice |
| 86 | Sales | high | A | No financial (non-stock) credit note | **done** 0142 |
| 87 | Sales | high | A | Posted receipt can't be reversed | **done** 0141 |
| 88 | Sales | high | A | Returns always go to sellable stock; no damaged / expired handling | **done** 0154: each sales return line is sellable / damaged / expired; damaged and expired goods go to the warehouse's «تالف ومنتهي» location (DAMAGED, auto-created, never sold from) or are written off on arrival (Dr the «تالف / هالك» / «منتهي الصلاحية» reason's account, else the default adjustment account / Cr Inventory); purchase returns can take goods from the damaged location |
| 89 | Sales | high | A | No bulk customer import | **done** |
| 90 | Sales | med | B | No short-close for sales orders | **done** 2026-12-17 (0173): «قفل الباقي» `POST /sales-orders/:id/close {reason}` on a confirmed / partly delivered order with no draft delivery; the rest stops being reserved and owed (credit exposure), no more deliveries, invoicing bills only what was delivered (`sales-order-reservation.e2e-spec.ts`) |
| 91 | Sales | med | B | Credit limit ignores open orders; checked outside the transaction | **done** with W1 (simulation, 2026-12-02): open orders and cheques in hand count, checked inside the posting transaction under a lock on the customer (confirmed 2026-12-17) |
| 92 | Sales | med | B | Pack price must be N × piece price; lists have no validity dates | **done** 2026-12-17 (0174): a list price per trading unit (carton at its own price, its breaks counted in cartons), dated offers per row (win over the regular price while in force), list validity dates; checked against the document's date (shared pricer, web + API) (`pricer.spec.ts`, `sale-pricing.int-spec.ts`) |
| 93 | Sales | med | B | No availability / reservation when taking orders | **done** 2026-12-17 (0173): the order's warehouse; confirmed orders reserve their undelivered rest (computed, not stored); setting `sales.stockReservationMode` allow / warn / block (default warn) checked on confirm through the sales limits, override `sales.override_limits`; the order form shows on hand / reserved / available per line (`sales-order-reservation.e2e-spec.ts`). Phase 2 not built: warnings when transfers, van loads or POS take reserved stock |
| 94 | Sales | med | B | Receipt allocation ignores credit notes | **done** 2026-12-17, no migration: financial credit notes were already counted (0142); returns' credit notes now come off too, the same «outstanding» as the invoice register (`receipt-allocation-credits.e2e-spec.ts`) |
| 95 | Sales | med | B | No collections per rep / rep scoping | **done** 2026-12-17 (0175): each receipt records who collected it (default: the recording user's rep, else the customer's rep; a rep limited to own records is always the collector; the accountant changes it, audited); a rep also sees receipts they collected for another rep's customer; collector filter and column on the receipts list; «تحصيلات المناديب» report by method and allocated / unallocated, drill-down to the list; commission stays with the seller (`receipt-collector.e2e-spec.ts`, `sales-scope.int-spec.ts`) |
| 96 | Sales | low | C | Drafts not editable; orders list lacks filters / export | open |
| 97 | Treasury/Branches | crit | A | POS drawer `from_treasury` pulls from any treasury, no approval | **done** 0155: change comes only from a treasury of the shift's branch, always with a supervisor's approval (logged as `cash_in`), and the approver must hold the withdraw right on it; the drawer offers same-branch sources and any-branch destinations |
| 98 | Treasury | high | A | Vouchers not date-guarded | **done** |
| 99 | Treasury | high | A | Item without an account posts, then the event fails | **done** |
| 100 | Treasury | high | A | Voucher cancellation booked to the main branch | **done** |
| 101 | Treasury | high | A | Default cash box company-wide (shop cash lands in HQ) | **done** 0155: one default per branch, kind and currency; plus a personal default box per user (`users.default_treasury_id`). A cash document with no treasury takes the user's default, else its branch's default / any box of the branch, else the main branch's (server `findDefaultTreasuryId`, web `TreasurySelect`) |
| 102 | Treasury | high | A | Branch users can't send cash to HQ / see received transfers | **done**: `GET /treasuries/transfer-targets` lists every company treasury (with its branch) as a transfer destination; the vouchers list is branch-scoped in SQL with incoming transfers included (badge «وارد»), and the receiving branch may open / print them but not cancel. The in-transit step stays with #109 |
| 103 | Treasury | high | A | Cheque registers ignore branch access | **done**: lists and cards scoped in SQL (#59); `/cheques/received/:id/collect|bounce` now checked against the receipt's branch by `BranchAccessInterceptor` (issued cheques act through `/supplier-payments/:id/…`, already checked) |
| 104 | Treasury | high | A | No per-user treasury access | **done** 0155: `user_treasury_access` (deposit / withdraw per treasury, like Daftra); no rows = every treasury of the user's branches; an Owner is never limited; read fresh (no new login). Enforced on receipts, supplier payments, refunds, cheque collection, vouchers (create / cancel), POS shift open and non-cash tenders, HR loan payout / repayment / from-custody, payroll payment; the treasuries list / statement shows only usable ones; the user page has a «الخزائن المتاحة» section |
| 105 | Treasury | med | B | Voucher cancel needs no separate permission | open |
| 106 | Treasury | med | B | Balances load every movement in memory under a lock | open |
| 107 | Treasury | med | B | Vouchers list: no date range / search / totals / export; stops at 1000 | **done** (closed 2026-12-18 on review): server-paged with dates, search, totals and Excel export, no 1,000 cap (gap #59, c879f2b) |
| 108 | Treasury | med | B | No cash-position report | open |
| 109 | Treasury | med | B | Inter-branch transfers have no in-transit step | open |
| 110 | Treasury | low | C | Vouchers can't carry attachments | open |
| 111 | Treasury | low | C | Treasury can be deactivated or moved while holding a balance | open |

Not a gap-tracker finding, the next roadmap item after wave A: reps' commissions, done 2026-11-29 (0157) — see 07 and 09.

### Added by the full-cycle test (2026-12-15, see 13-full-cycle-test-2026-12.md)
Fixed during the test (no tracker number before): `55d6044` (security: branch/rep filters lost on report queries), `e358f84`, `4849b5c`, `9f93ccd`, `548dcb3`, `2ba0706`, `2a0ce22`, `bd68b5a`.

| # | Module | Sev | Wave | Finding | Status |
|---|---|---|---|---|---|
| 112 | Users | med | B | Storekeeper role template lacks transfer approval (dispatch / receive); count posting stays with the manager by design | **done** 2026-12-15 |
| 113 | Sales | low | C | E-invoice credentials menu shows while taxes are off | **done** 2026-12-15 |
| 114 | Sales | low | C | A user linked to a sales rep must log in again before rep-scoped screens work | **done** 2026-12-15 |
| 115 | Sales | med | B | Rep cash goes to the branch default treasury, silently, when the rep has no box | **done** 2026-12-15 |
| 116 | Accounting | med | B | A bank treasury with no chart account is missing from bank reconciliation, with no hint | **done** 2026-12-15 |
| 117 | Fleet | low | C | Vehicle cost report doesn't flag fuel on a station's account not billed yet | **done** 2026-12-15 |
| 118 | Storefront | med | B | Connector test passes when the key lacks a needed scope; the customer then gets a bare 502 | **done** 2026-12-15 |
| 119 | Storefront | low | C | A re-presented cheque shows as «other» in the app statement | **done** 2026-12-15 |
| 120 | Printing | low | C | Invoice prints «الإجمالي قبل الضريبة» with taxes off | **done** 2026-12-15 |

## Remaining wave A, in the agreed order
1. ~~#31~~ (done 2026-11-28)
2. ~~#57 / #61~~ (done 2026-11-28)
3. ~~#58~~ (done 2026-11-28)
4. ~~#59 / #60 / #82 / #83~~ (done 2026-11-28, 0148–0150)
5. ~~#71–74~~ (#71 0151, #73 0152, #72 0153; #74 confirmed done with #59 / #83 on 2026-11-29)
6. #85
7. #88
8. ~~#97, #101–104~~ (done 2026-11-29, 0155)
9. ~~#46~~ (done 2026-11-29, 0156)

POS items wait until the client uses POS.
