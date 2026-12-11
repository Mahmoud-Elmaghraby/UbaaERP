# 12: Accounting module review, 2026-12-09

The owner asked (2026-12-09): is Accounting integrated with the other modules, what is missing, and is it flexible
enough (default accounts, room for more account slots)? A read-only review compared every outbox event with every
accounting listener, checked competitors' public docs, and listed the account mappings. The main claims (no void
for channel settlements / landed costs, one expense account for non-stock purchase lines, integrity checks) were
re-checked in the code. Nothing here is built yet: these are proposals for the owner.

## 1. Integration
**Verdict: integrated.** Every event that moves money or stock value has an accounting listener (50 handlers in
10 listener files), and almost every void / reversal is mirrored. Events with no listener don't need one (their
value is posted through `inventory.valuation.posted`, or they only feed HR).

Gaps:
| # | Gap | Effect |
|---|---|---|
| A1 | A posted **channel settlement** can't be voided (`channel-settlements.service.ts` has save / delete / post only) | A wrong marketplace settlement is fixed only by a manual entry |
| A2 | **Landed costs** can't be voided and aren't linked to the freight / customs bill (gap #78). The clearing account defaults to none, so it falls back to purchase expense 55 | The bill nets out only if the user books it to the same account; nothing checks it |
| A3 | Every **non-stock purchase-invoice line** goes to one account, purchase expense (55) | Services, utilities and a fixed asset bought on credit all land in 55; an asset needs a manual reclass |
| A4 | A posted **sales invoice** can't be cancelled (credit note only); purchases have the full-return + void pattern (backlog #69) | Inconsistent between sales and purchases |
| A5 | **Inter-branch** movements (stock / treasury transfers) post no due-to / due-from and no in-transit step (#109) | Company totals right; branch balance sheets not |
| A6 | No **unrealised FX revaluation** (deliberately deferred); realised FX is posted | Open foreign balances not revalued at period end |
| A7 (**done 2026-12-11**, see §4) | The **integrity page** checks 8 sub-ledgers (customers, notes receivable, suppliers, notes payable, treasury, inventory, employee advances, salaries payable) | Not covered: GRNI vs receipts not invoiced, commissions payable vs unpaid sheets, fixed-asset register vs asset / depreciation accounts, landed-cost clearing, VAT / withholding vs documents; no "posted document without an entry" check (closing a period does refuse pending / failed outbox events) |

## 2. Against competitors (Daftra, Qoyod, Wafeq, Odoo 18, Zoho Books — public docs)
Already there: recurring entries, budgets vs actual, bank statement import and reconciliation, prepaid / deferred
schedules, year-end closing, general ledger and party statements, comparative periods, entry approval (Daftra has
none), audit trail, attachments on entries, Excel export.

| Feature | Ubaa | Who has it |
|---|---|---|
| Cost centres in levels / projects / analytic tags | Partial: one flat list | Daftra (tree with % split), Qoyod (project + department), Odoo (analytic plans) |
| Fixed assets | Partial: straight-line only; the purchase itself isn't posted to the asset | Daftra (3 methods), Zoho (declining balance) |
| Opening balances | Partial: per customer / supplier / treasury / stock; no general-ledger opening wizard or import | Zoho, Wafeq |
| Withholding tax return (form 41) | Partial: totals in the VAT return report | not verified for competitors |
| FX revaluation | Missing | Odoo, Zoho, Qoyod |
| Inter-branch accounts | Missing | Odoo (inter-company) |
| Cash flow statement | Partial: operating activities only | — |
| Bank feeds | Missing (statement import exists) | Odoo, Zoho |

## 3. Flexibility of default accounts
- **Global slots:** 33 account columns in `accounting_settings`; every automatic posting reads its account from
  there or from an override below. No posting account is hard-coded by code.
- **Overrides that exist:** product category (revenue, COGS, inventory, inherited down the tree), customer group
  (receivables), each treasury / custody, each treasury expense / income item (fleet reuses these), each stock
  adjustment reason, each salary deduction, each fixed asset, each amortisation schedule.
- **No override for:** branch, single item, supplier or supplier group (payables always one account), warehouse,
  tax rate, the expense account of a non-stock purchase line, sales returns / discounts per category.
- **Adding a slot today** needs a migration (a new column) plus entity, DTO, settings page and listener changes.

**Proposal (forward-compatible, not built):** one account-determination table
`posting_account_rules(purpose, dimension_type, dimension_id, account_id, priority)` with one resolver,
`resolveAccount(purpose, context)`, walking a fallback chain per purpose (item → category tree → party → party group
→ branch) and ending at today's `accounting_settings` column — so nothing existing moves and no data migration is
needed. New purposes then cost code only. Medium effort (one migration, one resolver, listeners moved to it one at a
time); no §2 architecture change.

**Smallest step with the most value now:** an expense / asset account on product categories plus an optional
account (or treasury expense item) per non-stock purchase line (fixes A3), and supplier groups with their own
payables account (mirrors customer groups) — both built on the resolver so it can grow later.

## 4. Suggested order
**Before go-live:** A3 (account per non-stock purchase line — **done 2026-12-11**, migration 0168: a service line's own account, else its category's (up the tree), else 55; a stock line is refused one; a debit note reverses the same account; built on the existing category resolver in `posting-accounts.ts` rather than a second rules table, which would have duplicated it — benchmark: Odoo's product → category → default chain, Wafeq and Zoho's account per bill line), ~~A1 (void a channel settlement)~~ (moved out 2026-12-11: only the parked clothing customer uses marketplace channels), A2 (landed cost void
+ bill link + a warning when the clearing account is empty — **done 2026-12-11**, migration 0169: a cost made from a
posted freight / customs bill's service line credits the account that line was debited to (its own, its category's,
else 55), so bill and cost net out; linked costs can't exceed the line, and the bill can't be voided under a live cost;
a void takes the in-stock share off stock value in proportion to what is still on hand and the rest out of cost of
goods sold; the apply screen warns when unlinked with no clearing account — benchmark: Odoo creates the landed cost from
the vendor bill line, Zoho adds it on the bill, Daftra spreads it on the purchase invoice; Qoyod and Wafeq are
manual), A7 (integrity checks for GRNI, commissions payable,
fixed assets, and "posted without an entry" — **done 2026-12-11**, no migration: four new rows on «فحص سلامة البيانات» — GRNI
against each stock order line's received (net of returns) vs invoiced (net of debit notes): received-not-billed at the
receipts' cost, billed-not-received as a debit at the invoice value; commissions payable against approved sheets less
treasury payments (Sales) less commissions paid through payroll (HR adds its share to the same row); fixed-asset cost
and accumulated depreciation against the register (held assets' cost; opening accumulated + depreciation runs) on every
asset's own accounts, whose manual purchase lines are listed only when the row is off; and a list of posted documents
(13 kinds: sales / purchase invoices and notes, receipts and payments, financial notes, treasury vouchers except
transfers, commission sheets / payments, payroll runs / payments) with no journal entry naming them, each with its latest
outbox event's status and error — benchmark: Odoo reconciles GRNI only by reading the interim account's unreconciled
items, Zoho Books has bank reconciliation only, nothing equivalent found for Daftra / Qoyod / Wafeq. Still not
covered: landed-cost clearing and VAT / withholding vs documents).
**Soon after:** A4 (void a sales invoice like purchases), supplier-group payables, the resolver, cost-centre levels /
projects, FX revaluation, the withholding return, a general-ledger opening-balances import.
**Later:** A5 inter-branch accounts and in-transit (#109), declining-balance depreciation, a full cash-flow
statement, bank feeds, analytic tags.
