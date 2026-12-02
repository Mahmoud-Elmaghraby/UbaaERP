# 04: Automatic accounting postings and the correction model

Accounting books **only** from outbox events (`@OnOutboxEvent(..., { requiresFeature: ACCOUNTING })`). The listeners are in `apps/api/src/modules/accounting/infrastructure/events/`. This page is a map; the listener file is the authority for exact lines, rounding, currencies and branch splits.

**Rules every automatic entry follows:**
- **One entry per source:** `JournalEntriesService.createAuto` keys each entry by `(sourceReferenceType, sourceReferenceId)`, so a retried event never doubles an entry.
- **The date:** the document's business date, carried in the event metadata (e.g. `deliveryDate`, `returnDate`, `entryDate`); never the time the outbox ran.
- **The branch:** the source document's branch, or the main branch when it has none.
- **Approval:** with "review automatic entries" switched on, an entry stays a draft until someone approves it.
- **Missing mappings** are caught before the document posts (`assertMappingsConfigured`), so they never fail later in the outbox.

## Posting map
| Event | Entry (simplified) | Listener |
|---|---|---|
| `sales.sales_invoice.posted` | Dr AR (customer group's account) + withholding receivable / Cr revenue (category or default) + output VAT + table tax. Optional gross discount: Dr discount allowed | auto-posting |
| `inventory.stock_consumption.recorded` (delivery) | Dr COGS (category) / Cr inventory, dated on the delivery date | auto-posting |
| `inventory.stock_restoration.recorded` (sales return) | Dr inventory / Cr COGS | auto-posting |
| `sales.sales_credit_note.issued` | the mirror of the invoice for the returned lines (Dr sales returns + VAT / Cr AR) | auto-posting |
| `sales.financial_credit_note.posted` / `.voided` | Dr sales returns & allowances (per line, with its cost centre) + output VAT + table tax / Cr AR + withholding. The void is the mirror, on the void date | financial-note |
| `sales.payment_received.posted` / `.allocated` | Dr treasury (cash / bank) or notes receivable (cheque) + Dr discount allowed (settlement discount) / Cr AR; realised FX on allocation (`payment_fx:*`) | payment |
| `sales.payment_received.voided` | the mirror of every entry of the receipt, including FX, on the void date | payment |
| `sales.cheque.collected` / `.bounced` / `.collection_reversed` / `.represented` | collected: Dr bank / Cr notes receivable. Bounced: Dr AR (amount + the receipt's settlement discount) / Cr notes receivable + discount allowed. Collection undone (0156): Dr notes receivable / Cr bank. Re-presented (0156): the mirror of the bounce. Each keyed `<type>:<cheque event id>` | payment |
| `sales.customer_refund.posted` / `.cancelled` | Dr AR / Cr treasury, and its reverse | payment |
| `sales.customer.opening_balance_set` | Dr AR / Cr opening-balance equity (or the other way round) | opening-balance |
| `sales.channel_settlement.posted` | marketplace settlement: Dr treasury + Dr fee expenses / Cr AR, with refunds | auto-posting |
| `sales.pos_session.closed` | cash over / short: Dr cash / Cr over-short, or the reverse | auto-posting |
| `purchases.goods_receipt.confirmed` → inventory event `receipt` | Dr inventory / Cr GRNI (plus an FX difference to GRNI when the invoice came first) | inventory + auto-posting |
| `purchases.purchase_invoice.posted` | Dr GRNI / purchase expense + input VAT / Cr AP (+ withholding payable) | auto-posting |
| `purchases.purchase_return.confirmed` → inventory event `purchase_return` | Dr GRNI / Cr inventory | inventory |
| `purchases.purchase_debit_note.issued` (from a return) | the mirror of the invoice: Dr AP / Cr GRNI + input VAT | auto-posting |
| `purchases.financial_debit_note.posted` / `.voided` | Dr AP (+ withholding) / Cr purchase allowances «خصم مكتسب» (mapping `purchase_allowances_account_id`, default account 53) + input VAT. The void is the mirror | financial-note |
| `purchases.supplier_payment.posted` / `.allocated` / `.voided` | Dr AP / Cr treasury or notes payable (cheque), plus FX; an early-payment discount (0151) adds Dr AP / Cr «خصم مكتسب» (`purchase_allowances_account_id`). The void is the mirror | payment |
| `purchases.cheque.cleared` / `.clearing_reversed` / `.bounced` | cleared: Dr notes payable / Cr bank. Clearing undone (0156): Dr bank / Cr notes payable. Issued cheque bounced (0156): Dr notes payable + «خصم مكتسب» (the payment's discount) / Cr AP. Each keyed `<type>:<cheque event id>` | payment |
| `purchases.supplier.opening_balance_set` | Dr opening-balance equity / Cr AP | opening-balance |
| Inventory valuation kinds: `adjustment_gain/loss`, `opening`, `landed_cost_inventory/cogs`, counts | Dr/Cr inventory against the reason / adjustment account, the opening balances, or landed-cost clearing | inventory |
| `treasury.voucher.posted` | expense: Dr item account / Cr treasury. Income: Dr treasury / Cr item account. Transfer: Dr destination / Cr source. With the voucher's cost centre and branch | treasury |
| `treasury.voucher.cancelled` | the exact reverse, as its own entry, on the voucher's branch, with the voucher's cost centre (fixed 2026-11-30: before, the reversal lost it) | treasury |
| `treasury.treasury.opening_balance_set` | Dr/Cr treasury vs opening-balance equity (the difference) | treasury |
| `hr.loan.disbursed` / `hr.loan.repaid` | Dr employee advances / Cr treasury (custody included), and the reverse | hr |
| `hr.payroll.posted` | Dr salaries expense (net + installments + liability deductions, split by employee branch) / Cr advances (installments) + Cr salaries payable (net) + Cr each deduction's liability account. Dated on the month's last day | hr |
| `hr.payroll.paid` | Dr salaries payable / Cr treasury | hr |
| `sales.commission_sheet.approved` (0157) | Dr commission expense (5295, split by the branches of the base's documents) / Cr commissions payable (2111), on the month's last day | commission |
| `sales.commission.paid` / `.payment_voided` (0157) | Dr commissions payable / Cr treasury, and its mirror on the void date. Commissions settled through payroll: the payroll entry debits commissions payable for the payslip's `commission_minor` instead of the salaries expense | commission |
| `sales.commission_sheet.voided` (0157) | the mirror of the approval entry on the void date (refused while a payment or a posted payroll holds a line) | commission |
| `inventory.van_settlement.approved` (0159) | ONE entry per rep's settlement, on its date: hand-over Dr hand-over box / Cr rep's box; cash shortage on the rep Dr employee advances (117), as expense Dr cash over / short (56), paid in now Dr hand-over box — each / Cr rep's box; cash surplus Dr rep's box / Cr 56; stock shortage Cr inventory (category accounts) at cost against Dr advances (rep) / Dr hand-over box (paid) at the charge — cost or selling price per `sales.vanShortagePrice`, the excess Cr other income (44), a charge below cost Dr the reason account — or Dr the «عجز عربيات المناديب» reason account (expense; its own account, else inventory adjustments 54); stock surplus Dr inventory / Cr that reason account. No line names a treasury (the settlement lists its own treasury movements). The loan on the rep is recorded by HR from `inventory.van_settlement.charged_to_rep` with no money event of its own | van settlement |
| `inventory.van_settlement.voided` (0159) | the mirror of the approval entry on the void date; HR voids the loan from `inventory.van_settlement.loan_withdrawn` | van settlement |
| `fleet.cost.posted` (0161) | ONE entry per fleet money document, on its date and branch: Dr the expense item's account (fuel 5296 / maintenance 5297 / licences 5298 by `fleet_settings`, changeable) with the vehicle's cost centre — one line per account + cost centre — / Cr the treasury's account (fuel or maintenance or a renewal paid from a treasury; no line names the treasury: Fleet lists its own treasury movements) or Cr AP **naming the supplier** (a station's bill (SB-), maintenance on a workshop's account, a renewal on the issuer's account; the supplier's statement picks up the line). A fill-up on a station's account posts nothing until its station's bill. Source types `fleet_fuel_log` / `fleet_station_bill` / `fleet_service` / `fleet_document` | fleet |
| `fleet.cost.voided` (0161) | the mirror of that entry on the void date, keeping each line's cost centre, branch and supplier (`<type>:void`); waits (retried) until the posting exists | fleet |
| `fleet.cost.posted` — rent month (0162) | a rent month (RT-) on its due date: Dr the rent item's account («إيجارات» 522 by `fleet_settings.rent_category_id`, or the contract's own item) with the vehicle's cost centre and branch / Cr AP **naming the lessor** (a supplier). Source type `fleet_rent_charge`; voided by the same `fleet.cost.voided` mirror. A draft month posts nothing. Trips (0163) post nothing at all | fleet |
| `hr.loan.voided`, `hr.loan.repayment_voided`, `hr.payroll.payment_voided`, `hr.payroll.reversed` | the mirror of the original entry on the void / reversal date | hr |
| Fixed assets, amortisation, recurring entries, year-end closing | made by accounting's own scheduled services (not outbox events) | accounting services |


**Parties on automatic lines (2026-11-30, 0161):** an automatic entry now keeps the customer / supplier / employee / treasury its listener names on a line (before, only manual lines kept them), and `reverseAutoEntriesOf` carries them onto the mirror. Needed for the station bill's payables line; it also makes the van settlement's employee-advances line keep its employee. A listener must still not name a treasury when its module lists its own treasury movements (that line would count twice).

## The correction model (gaps #17, #69, #70, #86, #87)
Benchmarked against Odoo, Wafeq, Qoyod, Daftra and Zoho. **No posted document is ever edited or deleted.** It is corrected by a reversing document.

**How every void and reversal works:**
- A reason is required (3–500 characters).
- The date defaults to today; for a payroll run it defaults to the month's last day.
- The date can't be before the original document or inside a closed period.
- The document keeps its row, with `status = voided` (or `reversed`) plus `void_date`, `void_reason`, `voided_at` and `voided_by`.
- Accounting calls `reverseAutoEntriesOf(sourceId, { sourceReferenceTypes, entryDate })`.
  - Every automatic entry of the source gets a mirror entry, keyed `<type>:void`, with `reversal_of_entry_id` set.
  - A draft original is deleted instead.
  - If the original is not booked yet, the listener throws `JOURNAL_ENTRY.VOID_BEFORE_POSTING`, so the outbox retries later.
- Statements (customer, supplier, treasury) keep the original row and add a `*_void` row on the void date.
- In the web app, journal entries show source labels `<type>_void`.

| Document | How it is undone | Guards |
|---|---|---|
| Customer receipt / supplier payment (0141) | `POST /payments-received/:id/void`, `POST /supplier-payments/:id/void`. The allocations stop counting, so the invoices reopen | The receipt's cheque must still be in hand; not a POS receipt; not part of a posted channel settlement; the cash box must cover it; an issued cheque the bank cleared can't be voided. A voided supplier payment gives an endorsed cheque back |
| Sales invoice amount | **Financial credit note** (0142), or a goods return + credit note | — |
| Purchase invoice amount | **Financial debit note** (0143), or a purchase return + debit note | — |
| Posted purchase invoice (0144) | `POST /purchase-invoices/:id/void`: a full return of its receipt + an automatic debit note. The invoice stays `posted` with `voided` set | Unpaid, no debit note, direct invoicing only, no earlier returns, no landed costs, stock still on hand |
| Salary payment (0145) | `POST /hr/payroll-runs/:id/payments/:paymentId/void`. The lines go back to unpaid | — |
| Posted payroll run (0145) | `POST /hr/payroll-runs/:id/reverse` | Only with no live payment (void the payments first, as in Zoho). The installments it deducted reopen exactly (`hr_loan_settlements`), its bonuses / penalties are freed, the salary lock lifts, and a **corrected draft** opens (same month and scope; replaced amounts and hand adjustments carried over; `replaces_run_id`) |
| Loan payout (0145) | `POST /hr/loans/:id/void`. The money goes back to its treasury / custody | Nothing repaid yet |
| Loan cash repayment (0145) | `POST /hr/loans/:id/repayments/:repaymentId/void`. Exactly its installments reopen; a closed loan becomes active again | The treasury must cover the money going out |
| Treasury voucher | cancel (existing): the exact reverse on the voucher's branch | — |
| Rep's van settlement (0159) | `POST /van-settlements/:id/void`: the stock differences go back at their booked value, an unload still in transit is cancelled back onto the van, the hand-over / paid-in cash leaves the hand-over box, the loan is withdrawn, the entry is mirrored | The unload was not received yet; nothing of the loan was paid (payroll or cash); the boxes cover the money going back. A settlement loan can't be voided from HR (`HR_LOAN.FROM_SETTLEMENT`) |

## Ledger integrity (`GET /ledger-integrity`)
Each module registers a sub-ledger figure, and accounting compares it with the GL balance of the mapped account:

| Module | Figures |
|---|---|
| Sales | customers, cheques in hand |
| Purchases | suppliers, issued cheques |
| Treasury | each treasury |
| Inventory | stock value |
| HR | open loans, unpaid net payroll (posted payments only) |

When a row differs, the page lists the manual lines on that account that name no party, the usual cause. Figures are in the company currency, current state only.
