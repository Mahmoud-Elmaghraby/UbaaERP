# 10 — Whole-program simulation of Alomda (roadmap item 5) — report

Run 2026-12-02 (owner's go-ahead the same day: two months, volumes assumed by Claude). Purpose, in the owner's words: not
just a simulation but finding the defects and weak points before the client meets them.

## What was run

- **Tenant** `alomda_sim4` on the local machine (never the demo server), built by `db:simulate`-style generator
  `apps/api/src/database/simulation/` through the real HTTP API: `sim-setup.ts` (master data), `sim-days.ts` (the
  days), `sim-checks.ts` (the checks), `simulate.command.ts` (CLI: `--phase setup|days|check`). The API ran with a
  simulated clock (`sim-clock.cjs`, launch config `api-sim`, port 4020) so every document carries its business day.
- **Company**: 3 branches with a warehouse each, 400 lot-tracked items (piece / box / carton), 40 suppliers, 1,500
  shops + 30 wholesale customers, 12 reps with vans (each logged in as himself), 3 trucks, 15 drivers (their own
  logins), 80 employees, 5 accountants working in parallel (`acc1-5`).
- **Period**: 2026-10-01 → 2026-11-30, Fridays off: 52 working days, plus 2026-12-01 as the after-fixes measurement.
- **Each day**: purchases with lots → goods in; branch transfers; van loads (rep requests, storekeeper dispatches, rep
  receives); ~205 rep van sales with «collect now»; ~77 wholesale orders → delivery notes → truck trips (driver out,
  per-delivery marks, return) → invoices from the order; receipts (cash / transfer / cheques — collected when due, ~5%
  bounce and are re-presented); supplier payments; ~55 expense vouchers; fuel from the driver's custody or on a
  station's account; maintenance; daily rent generation + posting; sales returns (30% damaged); evening van
  settlements (shortages charged to the rep); cash to the bank. Month end: station bills, a Giza stocktake, the
  commission sheet, payroll (November: reversed and redone). One-offs: an employee loan, a leave, a credit-limit
  breach, a posted invoice voided, a rent month voided.

### Volumes produced (alomda_sim4)

| Document | Count | Document | Count |
|---|---|---|---|
| Sales invoices | 14,578 (7,289 + 7,287 posted) | Receipts | 12,592 (266 by cheque) |
| Sales orders / delivery notes | 14,582 / 14,582 | Sales returns | 732 |
| Purchase invoices | 773 | Supplier payments | 424 |
| Stock transfers (incl. van loads) | 869 | Van settlements | 624 |
| Treasury vouchers | 3,168 | Truck trips | 284 |
| Fuel fill-ups / maintenance | 353 / 26 | Journal entries | 48,973 |
| Stock movements | 165,619 | Outbox events | 65,686 |

≈ 93,000 API calls. **Note**: counts match the agreed plan, but sales *value* came out ≈ 153M EGP a month, not the
assumed ~30M — the generator's wholesale carton prices were too high. It changes no finding below (they are about
logic and timing), but the money totals are not Alomda-sized.

## Result of the checks

Weekly and month-end checks (`checks.jsonl` in the run's out dir): trial balance balanced every time; no outbox event
failed in two months; after the last day (in-transit transfers received) **every control account equals its
sub-ledger to the piastre**: inventory 77,266,334.10 = stock value; customers 71,384,910.86; suppliers
166,990,421.45; notes receivable 14,187,817.94; banks 64,376,843.33; cash boxes 402,420.27; custodies 321,264.00;
employee advances 11,930.82; salaries payable 0. The weekly inventory differences (14,782 → 162,672) were exactly the
damaged returns travelling from the vans to the branch damaged locations, waiting for the storekeeper (see note 4).

## Defects found and fixed (each with a test that fails before the fix)

1. **Delivery FEFO lots round-tripped through the line unit (serious).** `sales/application/services/deliveries.service.ts`
   confirm(): planned lots were stored in the line's unit rounded to 4 decimals and converted back for Inventory
   (80 pieces / 48 = 1.6667 carton → 80.0016). Every carton / box line split over two lots left dust in the lots;
   within two days deliveries failed in the outbox ("requested 240.0048, available 240"), confirms returned HTTP 500
   (a dust lot rounding to 0), transfers and van loads were refused with stock on the shelf, and confirmed deliveries
   never moved their stock. Fix: Inventory receives the planned base quantities. Test: e2e
   `delivery-fefo-lots` "a box line split over two lots moves whole pieces".
2. **Outbox dispatcher capped at 4 events/s per tenant.** One batch of 20 per 5-second tick: after a morning of ~205 rep
   invoices the queue took ~220 s to drain, so stock and journal entries lagged minutes behind at peak and goods just
   bought weren't loadable. Fix: `shared/outbox/application/services/outbox-dispatcher.service.ts` keeps claiming
   batches within a tick while they come back full, up to 2 s per tenant (fairness kept). Unit test
   `outbox-dispatcher.service.spec.ts`.
3. **Stock check counted a delivery twice while its outbox event was being marked processed.** The availability checker
   subtracts every not-yet-processed delivery event, but Inventory commits the movement before the dispatcher marks
   the event processed (and an event whose other listener failed stays pending with its movement in): a rep with 24
   on the van was refused 12 ("available -24"). Fix: `shared/catalog/stock-availability-checker.ts` skips events whose
   movement exists (same item locks on both sides). Integration test in `stock-availability.int-spec.ts`.

**Measured on the same workload** (2026-12-01, API with the three fixes vs the 52-day average without):
outbox drain after the reps' sales 70 s instead of ~220 s; a whole simulated day 154 s instead of ~350 s; 0 failures.

## Weak points — need a decision or their own task

| # | Finding | Evidence | Suggestion |
|---|---|---|---|
| W1 | ~~**Credit limits silently not enforced by default** (`sales.creditLimitMode` = 'off'): a limit typed on the customer card does nothing~~ **Done 2026-12-03**: `sales.creditLimitMode` defaults to 'warn'; the exposure is the ledger balance + confirmed orders not invoiced yet + his cheques still in hand + the new document; new settings `sales.overdueInvoiceMode` (off / warn / block, default 'warn') and `sales.overdueGraceDays` (default 0) warn or block a sale to a customer with an invoice past its due date; in 'block' a user without the override is refused (`CUSTOMER.CREDIT_LIMIT_EXCEEDED` / `CUSTOMER.OVERDUE_INVOICES`), one with it must type a reason, kept in the audit log (`credit_override`); the check locks the customer row so two postings at once can't both pass; the customer form says «limits are off» when the mode is 'off' | a rep without the override posted 20,000 on credit to a 15,000-limit shop (2026-10-22). Checked on the sim tenant: warn callout on an order over the limit, reason dialog in 'block' | tenants that already stored 'off' keep it (only the default changed); new tenants and tenants that never touched it get 'warn'. Guarded by `test/e2e/customer-credit.e2e-spec.ts`; Alomda's onboarding should still pick 'block' or 'warn' on purpose |
| W2 | ~~**Logins are CPU-heavy**: `bcryptjs` (pure JS, 12 rounds) on the event loop~~ **Done 2026-12-03**: passwords and POS PINs hash with Node's built-in scrypt (OWASP option N=2^15, r=8, p=3) on the thread pool, no new dependency (`shared/auth/password-hash.ts`); an old bcrypt hash still verifies and is replaced at the next login; supervisor PINs are checked in parallel | before: 3,017 logins avg 1.5 s, max 4.2 s (5.9 s avg at the first burst); other requests wait meanwhile. After, on the sim tenant: 4 parallel logins ~300 ms each (bcryptjs: ~900 ms with a 394 ms event-loop stall), other requests during the burst max 54 ms | first login of each user is slower once (bcrypt check + rehash, ~0.7 s) |
| W3 | ~~**Big stock documents are slow and hold the item locks for their whole length** (per-line FEFO plan + movement queries in one transaction)~~ **Done 2026-12-03**: a transfer's dispatch / receive / post / cancel plans every line's lots in one pass (`StockMovementsService.planOutgoingLotsMany`: FEFO candidates read once per location, lots an earlier line takes are gone for the next) and records all its legs at once (`recordTransferLegs`: products, stock levels and lot levels read once, the same costing worked out in memory leg by leg, then bulk upserts / one multi-row movements insert); the lines are stamped in one UPDATE; the variant locks (and the availability check's) are one statement in the same sorted order | 400-line branch transfer post 48 s; van-load dispatch avg 1.9 s / receive 1.9 s (max 5.4 s) for ~70 lines. Measured on the sim tenant (alomda_sim4, lot-tracked items, inside a rolled-back transaction, same harness before / after): 400-line post 7.9 s / 11,218 queries → 1.2-1.3 s / 41 queries; 70 lines dispatch 0.83 s + receive 0.50 s / 1,983 queries → 0.21 s + 0.14 s / 46 queries; the resulting movements (quantities, values, averages, lots) hash identically before and after | guarded by `test/integration/stock-documents.int-spec.ts` (a posted transfer = its legs recorded one by one: lots spanning, a variant on several lines, fractional quantities, untracked items); other documents (deliveries, receipts, returns) still record line by line, batch them the same way if they show up slow |
| W4 | ~~**Outbox still ~70 s at peak after fix 2**~~ **Done 2026-12-06**. Profiled from the run's own 65,686 events (the gap between consecutive events of one claimed batch = one event's listeners): `sales.delivery.confirmed` 74 ms avg (p95 141), sales invoice / payment / COGS / voucher journal entries 19-33 ms, everything else smaller — a rep sale's ~4 events ≈ 130 ms, so ~205 sales are ~27 s of work; the other ~43 s were the dispatcher idling (2 s of work per 5 s poll). Fixes: (1) a tick that leaves a tenant backed up starts the next round at once instead of after the poll interval (every tenant still gets its turn each round); (2) the delivery stock listener plans every line's lots in one pass and records all movements at once (`planOutgoingLotsMany` + `recordTransferLegs` with `outgoingType: 'out'`, the W3 batch path), and `stockItemVariantIds` reads the products in one query | 2026-12-01; profile query on alomda_sim4 `outbox_events` | 40 deliveries × 12 lines (half lot-tracked): 4.5 s → 1.1 s (112 → 27 ms each), movements / values / lots hash identical before and after; guarded by `outbox-dispatcher.service.spec.ts` (follow-up round), `document-lots` / `stock-integrity` integration and `delivery-fefo-lots` e2e. Not re-run on a full simulated day: expected peak ≈ 20 s. Left as is: the journal-entry listeners' ~20 ms floor (each gated listener re-reads the plan + toggles, then several sequential account lookups) — batch or cache them if a bigger tenant shows it |
| W5 | ~~**A delivery shows «confirmed» while its stock movement may fail later in the outbox; only the background-operations page shows it**~~ **Done 2026-12-06**: `GET /background-status/:entityId` counts one document's open outbox rows (waiting / failed, with the reasons); the delivery, goods receipt, sales / purchase return, sales / purchase invoice, payment received and supplier payment pages show a red alert under the header when their background work failed (the operation, the reason without its code, and for admins a link to retry it) and a quiet line while it is still running; the home page's «needs attention» shows failed operations to admins (only when there are some); the background-operations list names each operation's document (number + link) | defect 1 | guarded by `test/e2e/document-background-status.e2e-spec.ts`; no push notification / email yet: add one if admins miss the home row |
| W6 | ~~**`GET /van-loads/my-van/stock` returns the van's DAMAGED location rows together with the sellable ones**~~ **Done 2026-12-06**: each row says `damaged` (the van's DAMAGED location) and the damaged rows come after the sellable ones; the rep's «عربيتي» screen lists sellable stock first and the damaged / expired returns in their own marked block («مش للبيع، بترجع المخزن في التسوية»); the simulation's rep sales and van reloads count only the sellable rows (before, a damaged row could overwrite the sellable quantity of the same item) | rep stock screen | guarded by `test/e2e/van-loads.e2e-spec.ts` (after a sellable and a damaged return: `[16, false], [1, true]`) |
| W7 | ~~**Transfers of damaged returns from the vans wait in transit until a storekeeper receives them — 205 of them piled up in the run**~~ **Done 2026-12-06**: the receiving side is now reminded (Odoo, NetSuite, Zoho and Daftra all keep the receipt manual; Odoo counts late transfers on its inventory dashboard, NetSuite has no built-in «to receive» reminder) — inventory setting «التحويل يعتبر متأخر بعد (يوم)» (migration 0164, 1-60, default 1); `GET /stock-transfers/awaiting-receipt` counts the transfers dispatched into the user's branches (vans aside: the rep receives his own loads) and the late ones; the home page's «needs attention» shows them to whoever can receive transfers (red with «X منها متأخر» when some are late, opening the late ones); the transfers list flags each late row «متأخر» and filters «المتأخر بس» (`late=true`); no automatic receipt (kept as a control point) | weekly inventory differences | guarded by `test/e2e/transfers-awaiting-receipt.e2e-spec.ts`; an «auto-receive the damaged unload at settlement approval» option can follow if a customer asks |
| W8 | ~~**A voided rent month is not regenerated (by design) — the vehicle then shows no rent that month**~~ **Done 2026-12-06** (owner's pick: a manual redo, never automatic): a voided or skipped rent month has «أعد إنشاء إيجار الشهر» — `POST /vehicle-rent-charges/:id/redo` makes a new draft month (new RT- number) at the contract's amount for that month, on the old month's branch and lessor, naming the month it replaces («بديل RT-…» / «اتعمل بدله RT-…»); one live (draft / posted) month per contract and due date, a month redone at most once (migration 0165); the schedule still never makes a month twice on its own | 2026-11-10 | guarded by `test/e2e/fleet-rent.e2e-spec.ts` (redo, a second redo and a posted month refused, the schedule adds nothing, posting the redo brings the vehicle's rent back) |
| W9 | ~~**Lot expiry and in-transit as-of use Postgres' clock / timestamps, documents the app's local date; near midnight Cairo vs UTC they can disagree by a day, and a back-dated transfer is placed on its entry day in historical in-transit**~~ **Done 2026-12-06**: lot expiry (FEFO picking, the expired-lot check, sellable stock) compares against the app's business date (`localIsoDate()`), not Postgres' `CURRENT_DATE` (UTC); in-transit value as of a date counts a transfer from its transfer date until the business day its arrival (or cancel-return) leg is dated — the same days the valuation uses — instead of the dispatch / receive timestamps | code reading + the simulated clock | guarded by `test/integration/stock-documents.int-spec.ts` (a transfer dated 3 days back is in transit at the end of each day from its date to yesterday, not before it nor after the receipt) and `test/e2e/delivery-fefo-lots.e2e-spec.ts` |
| W10 | ~~`GET /treasuries` computes balances from all movements: 0.3-3.3 s already~~ **Done 2026-12-03**: each movement source also sums in SQL (`sumMovements`), used by the balances and by the withdrawal check; dated balances / statements keep the list | two months of data; after: all-treasury totals 9-15 ms instead of 76-86 ms on the sim data, `GET /treasuries` 110-140 ms; sums identical for every treasury | guarded by `test/integration/treasury-movement-totals.int-spec.ts` (SQL totals = list totals per source) |

Confirmed as correct behaviour (no change): a posted invoice can't be cancelled (SALES_INVOICE.NOT_CANCELLABLE) — the
void is a full return + credit note; returning more than delivered is refused; a payroll reversal creates the
corrected draft itself (a second «new run» is refused with HR_PAYROLL.NO_EMPLOYEES); a driver's fuel custody needs
«standing custody» (allowTopUp) to be topped up while it has a balance.

## Run notes / limits

- Postgres' own `now()` / `CURRENT_DATE` are not simulated (created_at, lot expiry, dispatch timestamps are real
  2026-12-02 times); near-expiry lots were therefore dated mid-December.
- Tokens expire as the simulated clock jumps, so the run logged in ~3,000 times — the login figures above are a
  worst case, not daily use.
- Failures logged by the run: 14 in 52 days — 6 returns of an already-returned line (generator picked the same
  invoice), 2 refusals from defect 3, 6 station bills (generator bug, bills posted by hand), 1 payroll re-run
  (generator; corrected draft posted by hand). All in `failures.json`.
- Restore points every week: `<out>/snapshots/alomda_sim4-<day>.dump` (pg_dump -Fc) + `state-<day>.json`.
- `alomda_sim4` stays as a demo company with two months of history (owner `owner@alomda-sim.local`). Earlier partial
  tenants `alomda_sim`, `alomda_sim2`, `alomda_sim3` were dropped on the owner's word (2026-12-02).
- Not done: a stress test on a separate staging server (roadmap item 5's second half) and the parallel run with the
  client's real data (the recommended next step before go-live).
