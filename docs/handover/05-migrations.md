# 05: Tenant migrations (0001 → 0163)

Auto-discovered by filename and applied in order to every tenant schema (`pnpm --filter api db:migrate`). Provisioning a new tenant runs the same path. Never edit an applied migration; add the next number. 0033 does not exist (a number skipped early on). Each line below is the first line of the file's own doc comment: open the file for the full reason.

| Migration | Summary |
|---|---|
| `0001_create_tenant_settings` | tenant_settings (CLAUDE.md §16.1 / master doc §16.1): a single settings |
| `0002_create_branches` | branches (master doc §16.1): one of the entities every later module's |
| `0003_create_numbering_sequences` | numbering_sequences (master doc §16.1: "flexible document numbering"). |
| `0004_create_document_templates` | document_templates (master doc §16.1 / §9.2: "simple print-template |
| `0005_create_tax_rules` | tax_rules (master doc §16.1: "fully definable taxes"). `rate` is a |
| `0006_create_custom_field_definitions` | custom_field_definitions (CLAUDE.md §7): metadata the dynamic form |
| `0007_create_permissions` | permissions (master doc §16.2): a fixed system catalog, not tenant- |
| `0008_create_roles` | roles (master doc §16.2). Tenant-manageable ("أدوار مخصصة" — custom |
| `0009_create_role_permissions` | role_permissions (master doc §16.2): join table, composite PK. The |
| `0010_create_users` | users (master doc §16.2): tenant-schema ERP users (employees, managers, |
| `0011_create_user_branch_access` | user_branch_access (master doc §16.2): which branches a user may |
| `0012_create_approval_chains` | approval_chains (master doc §16.2, §15.1): the MVP's simple linear |
| `0013_create_audit_logs` | audit_logs (master doc §16.2): append-only — no updated_at, rows are |
| `0014_create_refresh_tokens` | refresh_tokens: backs JWT refresh-token rotation/revocation for the |
| `0015_create_units_of_measure` | units_of_measure (master doc §16.3): a small tenant-editable lookup |
| `0016_create_warehouses` | warehouses (master doc §16.3): physical/logical stock locations. |
| `0017_create_products` | products (master doc §16.3): the base/template item. `attributes` |
| `0018_create_product_variants` | product_variants (master doc §16.3): the actual stockable/sellable |
| `0019_create_stock_levels` | stock_levels (master doc §16.3): one row per (variant, warehouse), |
| `0020_create_stock_movements` | stock_movements (master doc §16.3): append-only ledger of every stock |
| `0021_seed_inventory_permission` | Extends the fixed permission catalog (see 0007) with Inventory's single |
| `0022_add_branch_id_to_warehouses` | Optional link from Inventory's warehouses to Settings' branches. |
| `0023_create_warehouse_locations` | warehouse_locations (competitor research, CLAUDE.md §17 — Odoo ships |
| `0024_add_location_to_stock` | Adds location_id to stock_levels/stock_movements (tracking granularity |
| `0025_add_conversion_to_units_of_measure` | Unit-of-measure conversion (competitor research, CLAUDE.md §17 — Odoo's |
| `0026_create_landed_costs` | Landed Cost (competitor research, CLAUDE.md §17 — Odoo/Zoho's "landed |
| `0027_create_stock_lots` | Lot/Serial/Expiry tracking (competitor research, CLAUDE.md §17 — Odoo/ |
| `0028_grant_missing_permissions_to_owner` | Bug fix: 0009's dynamic "INSERT ... SELECT ... FROM permissions" grant |
| `0029_create_suppliers` | suppliers (master doc §10, CLAUDE.md §17.2 competitor-research pass, |
| `0030_create_purchase_requisitions` | purchase_requisitions + purchase_requisition_lines (master doc §10, step |
| `0031_create_rfq_and_supplier_quotations` | request_for_quotations (+ rfq_lines, rfq_suppliers) and |
| `0032_create_purchase_orders` | purchase_orders + purchase_order_lines (master doc §10, step 3 — |
| `0034_add_purchase_order_receipt_statuses` | Extends purchase_orders.status to add 'partially_received' and |
| `0035_create_goods_receipts` | goods_receipts + goods_receipt_lines (master doc §10, step 3 — |
| `0036_create_purchase_returns` | purchase_returns + purchase_return_lines (master doc §10, step 3 — |
| `0037_create_outbox_events` | outbox_events (master doc §5/§2.7 [مستقر] — the Outbox Pattern). |
| `0038_create_purchase_invoices` | purchase_invoices + purchase_invoice_lines (master doc §10, step 3 — |
| `0039_create_customers` | customers (master doc §10, step 4 — Sales). Foundational entity for |
| `0040_create_eta_credentials` | eta_credentials (CLAUDE.md §8's mandatory Egyptian e-invoice |
| `0041_create_quotations` | quotations + quotation_lines (master doc §10, step 4 — Sales, Stage |
| `0042_create_sales_orders` | sales_orders + sales_order_lines (master doc §10, step 4 — Sales, |
| `0043_add_sales_order_delivery_statuses` | Extends sales_orders.status to add 'partially_delivered' and |
| `0044_create_deliveries` | deliveries + delivery_lines (master doc §10, step 4 — Sales, Stage 4). |
| `0045_create_sales_invoices` | sales_invoices + sales_invoice_lines (master doc §10, step 4 — Sales, |
| `0046_create_payments_received` | payments_received + payment_allocations (master doc §10, step 4 — |
| `0047_create_sales_returns` | sales_returns + sales_return_lines (master doc §10, step 4 — Sales, |
| `0048_create_chart_of_accounts` | chart_of_accounts (master doc §10/§16.6, CLAUDE.md §10 — step 5, |
| `0049_create_fiscal_years` | fiscal_years + accounting_periods (CLAUDE.md §10 — step 5, Accounting). |
| `0050_create_journal_entries` | journal_entries + journal_entry_lines (CLAUDE.md §10/§16.6 — step 5, |
| `0051_add_journal_entry_source_reference` | Adds idempotency plumbing to journal_entries (CLAUDE.md §10 — step 5, |
| `0052_create_accounting_settings` | accounting_settings (CLAUDE.md §10 — step 5, Accounting, Stage 6/7: |
| `0053_create_sales_credit_notes` | sales_credit_notes + sales_credit_note_lines (master doc §10, step 4 |
| `0054_add_invoice_posting_accounts` | Extends accounting_settings (migration 0052) with the three mappings |
| `0055_create_cost_centers` | Cost Centers (CLAUDE.md §10 — step 5, Accounting, Stage 4 — |
| `0056_add_cost_center_to_journal_entry_lines` | The tagging half of Stage 4 (see migration 0055's own comment): an |
| `0057_add_reconciliation_to_journal_entry_lines` | Bank reconciliation status (CLAUDE.md §10 — step 5, Accounting, Stage |
| `0058_create_bank_accounts` | Bank Accounts (CLAUDE.md §10 — step 5, Accounting, Stage 5 — |
| `0059_create_pos_sessions` | POS Cash Sessions (CLAUDE.md §10 — step 4, Sales — POS feature, |
| `0060_add_pos_session_id_to_payments_received` | Adds the join point PosSessionsService.close() needs (migration |
| `0061_add_cash_accounts_to_accounting_settings` | Extends accounting_settings (migration 0052) with the two mappings |
| `0062_add_discounts_to_sales_orders` | Discounts (POS feature Stage 2, CLAUDE.md §10 — step 4, Sales — POS; |
| `0063_add_is_system_default_to_customers` | Walk-in/Cash Customer (POS feature Stage 2, CLAUDE.md §10 — step 4, |
| `0064_add_warehouse_to_pos_sessions` | POS feature Stage 3 (see claude/sales-pos-research.md) — adds the |
| `0065_create_account_action_tokens` | account_action_tokens: one-time, hashed tokens backing two related |
| `0066_add_totp_to_users` | Optional per-user TOTP two-factor authentication (CLAUDE.md audit |
| `0067_create_user_backup_codes` | Single-use 2FA recovery codes ("I lost my phone"), issued once when a |
| `0068_widen_account_action_tokens_purpose` | Widens account_action_tokens.purpose to also allow 'mfa_challenge' — |
| `0069_create_tenant_feature_toggles` | tenant_feature_toggles (claude/platform-flexibility-strategy.md, |
| `0070_add_company_profile_to_tenant_settings` | Settings' "General" tab has, until now, carried only currencyCode. |
| `0071_create_attachments` | attachments (claude/attachments-strategy.md, approved 2026-09-12 — see |
| `0072_create_exchange_rates` | exchange_rates (claude/multi-currency-strategy.md, Phase 1 — confirmed |
| `0073_add_exchange_gain_loss_account_to_accounting_settings` | Extends accounting_settings (migration 0052) with the one mapping |
| `0074_seed_multi_currency_toggle_disabled` | Seeds one explicit `enabled: false` row into tenant_feature_toggles |
| `0075_product_master_data` | Product master data rebuild, part 1 (inventory step 3 — |
| `0076_product_barcodes_and_scale` | Product master data, part 2 (inventory step 3b). |
| `0077_document_line_lots` | Lots / expiry / serials on documents (inventory step "lots & expiry"). |
| `0078_stock_counts` | Stock counts (inventory step 3 — reports & operations): one document type |
| `0079_product_units` | Selling and buying in more than one unit (inventory step 3b part 2). |
| `0080_outbox_claimed_at` | outbox_events.claimed_at: when the dispatcher flipped a row to |
| `0081_inventory_value_and_fx` | Cost accuracy (inventory completion, item 3). |
| `0082_inventory_permissions` | Granular Inventory permissions (inventory completion, step 4). Replaces |
| `0083_stock_transfers` | Warehouse transfer document (inventory completion, step 4) — replaces the |
| `0084_stock_adjustments_and_inventory_accounts` | Stock adjustments as a numbered document + the accounts every inventory |
| `0085_product_images` | Item images (inventory completion, step 4 — CLAUDE.md §4: MinIO from the |
| `0086_seed_default_units` | A new tenant could not create its first item: no unit of measure existed |
| `0087_outbox_backoff` | Outbox retries with exponential back-off. Before, a failing event was |
| `0088_default_posting_accounts` | Default accounts for the three mappings still left empty on a new |
| `0089_payment_bank_accounts` | Customer receipts reach the ledger. |
| `0090_create_supplier_payments` | supplier_payments + supplier_payment_allocations — the Purchases mirror |
| `0091_invoice_taxes_setup` | Taxes on invoices — setup part (the invoices themselves get their tax |
| `0092_document_line_taxes` | Invoice taxes — the documents (setup was 0091). |
| `0093_company_profile_for_printing` | Printing (central print service): the company header every printed |
| `0094_party_opening_balances` | Opening balances of customers and suppliers (رصيد أول المدة) — what was |
| `0095_treasury` | Treasury module (الخزائن) — where money physically sits: cash boxes, bank |
| `0096_purchase_debit_notes` | Purchase debit notes (إشعار خصم مورد) — issued automatically when a |
| `0097_default_unit` | The unit a new product gets when none is chosen (Inventory settings). A |
| `0098_currencies` | Currencies the tenant works with (Settings › Currencies): the company |
| `0099_sales_channels` | Sales channels and marketplace settlements (Jumia / Noon / Amazon…). |
| `0100_marketplace_expense_items` | Ready expense items for marketplace settlements (migration 0099): what a |
| `0101_variant_prices` | A variant's own prices (XXL dearer than S…). NULL = the product's price, |
| `0102_price_lists` | Price lists (قوائم الأسعار): wholesale, retail, distributors… for any
 |
| `0103_goods_receipt_source_invoice` | Direct purchase invoicing (Goods Receipts turned off): the invoice makes
 |
| `0104_delivery_source_invoice` | Direct sales invoicing (Deliveries turned off): the invoice makes its own
 |
| `0105_year_end_closing_and_entry_attachments` | Accounting completion:
 |
| `0106_accounting_completion` | Accounting completion (approved 2026-11-02, "قفل الحسابات مطلقاً"):
 |
| `0107_sales_integrity` | Sales audit fixes (audit-02, 2026-11-02):
 |
| `0108_channel_refund_returns` | A marketplace refund in a settlement (the platform takes the money back,
 |
| `0109_customer_credit_limit` | Customer credit limits (2026-11-05):
 |
| `0110_sales_reps` | Sales representatives (المندوبين).
 |
| `0111_invoice_installments` | Installment schedules (التقسيط) on sales invoices — a collection plan,
 |
| `0112_cheques` | Cheques (دورة الشيكات), approved 2026-11-05.
 |
| `0113_pos_operations` | POS operations (2026-11-05):
 |
| `0114_purchases_integrity` | Purchases integrity (2026-11-06):
 |
| `0115_purchase_price_lists` | Supplier price lists (قوائم أسعار الموردين): the same price_lists / price_list_items tables |
| `0116_audit_log_user_index` | Audit log by user: the users screen shows each user's last sign-in and recent activity, and the |
| `0117_trade_permissions` | Granular Sales and Purchases permissions, the same way 0082 split Inventory. 'sales.manage' and |
| `0118_activity_feature_defaults` | Activity options (feature-catalog.ts, 2026-11-09): marketplaces, installments, sales reps, |
| `0119_app_settings` | The central settings store behind the settings hub: one row per option someone has changed |
| `0120_sales_settings` | Settings hub phase 2: sales, POS and document-date settings. |
| `0121_purchases_settings` | Settings hub phase 3: purchases. The settings themselves live in app_settings (a missing row is |
| `0122_price_list_adjust_and_categories` | Price lists, part 2 (clothing client: one price on Amazon / Jumia, another for the walk-in |
| `0123_hr_core` | HR module, step 1 (docs/claude-context/project-docs/hr-module-plan-2026-11-11.md): |
| `0124_hr_salaries` | HR module, step 2 (project-docs/hr-module-plan-2026-11-11.md): salary components and each |
| `0125_hr_attendance` | HR module, step 3 (project-docs/hr-module-plan-2026-11-11.md): shifts, public holidays and |
| `0126_hr_leaves` | HR module, step 4 (project-docs/hr-module-plan-2026-11-11.md): leave types, yearly balances and |
| `0127_hr_loans_adjustments` | HR module, step 5 (project-docs/hr-module-plan-2026-11-11.md): employee loans/advances and |
| `0128_hr_payroll` | HR module, step 6 (project-docs/hr-module-plan-2026-11-11.md): the monthly payroll run. |
| `0129_stock_movement_date` | stock_movements.movement_date — the business date of a stock movement (the date on the |
| `0130_branch_dimension` | Branches as a dimension (project doc branches-plan-2026-11-18): one company, one chart of |
| `0131_sales_rep_employee` | A sales rep may be one of the company's employees (HR). Optional: a rep can still be an outside |
| `0132_journal_line_parties` | Who / where a journal line belongs to (project doc journal-line-parties-2026-11-18): |
| `0133_chart_of_accounts_cost_of_sales` | Gross profit on the income statement (gap audit 2026-11-20): the statement needs to know which |
| `0134_fixed_asset_depreciation_error` | Depreciation resilience (pre-go-live audit 2026-11-20): the monthly depreciation run used to |
| `0135_posting_accounts` | Posting accounts by category / customer group, gross discounts and settlement discounts |
| `0136_amortisation_schedules` | Prepaid expenses and deferred revenue (مصروفات مقدمة / إيرادات مؤجلة): |
| `0137_accounting_permission_levels` | Accounting permissions in four levels (pre-go-live audit; Qoyod, Daftra and Odoo separate these): |
| `0138_custody_treasuries` | Cash custody (عُهد) as a treasury kind (decision 2026-11-20; booked like Qoyod / Daftra): |
| `0139_salary_component_liability` | A deduction component can be money the company owes someone else (decision 2026-11-20): the |
| `0140_employee_attendance_tracked` | Gap #16: reps and drivers never use the fingerprint device, so rebuilding the attendance sheet |
| `0141_payment_void` | Gaps #87 / #69: a posted customer receipt or supplier payment can be voided (إلغاء سند). |
| `0142_financial_credit_notes` | Gaps #86 / #70 — the financial credit note (إشعار دائن مالي): an amount credited to a customer |
| `0143_financial_debit_notes` | Gap #70 — the financial debit note (إشعار مدين مالي): the supplier credits us after the purchase |
| `0144_purchase_invoice_void` | Gap #69 — cancelling a posted purchase invoice (إلغاء فاتورة شراء مرحّلة). Like Wafeq, it is not |
| `0145_hr_reversals` | Gap #17: HR money documents can be undone by a reversing document — nothing is deleted. |
| `0146_sales_role_separation` | Gaps #57 / #61: `sales.post` split into orders.confirm / deliveries.confirm / invoices.post / payments.post, plus `sales.deliveries.view` and `sales.view_all` (reps' own records). Existing roles keep everything. |
| `0147_audit_log_append_only` | Gap #58: a trigger makes audit_logs append-only — no UPDATE, DELETE or TRUNCATE, ever. |
| `0148_document_totals` | Gap #82: stored totals (net / table tax / VAT / withholding / grand) on sales invoices, sales credit notes, purchase invoices and purchase debit notes, kept by statement-level triggers on the line tables; `document_totals_mismatches()` for the integrity page. |
| `0149_list_indexes` | Gaps #59 / #83: indexes for the server-paged invoice / receipt lists (newest first, document date, branch, reps' customers, return → credit note). |
| `0150_more_list_indexes` | Gap #59 phase 3: newest-first indexes for the other document lists (sales and purchases), the cheque due-date order on both sides, and the by-name order of customers / suppliers / products. Indexes only. |
| `0151_purchase_discounts` | Gap #71: discount columns (type / percentage / fixed, the 0062 CHECK) on purchase orders, purchase invoices and their lines, plus a header `currency`; `settlement_discount_amount` on supplier payments and allocations; fills «خصم مكتسب» (code 53) into `purchase_allowances_account_id` where still empty. |
| `0152_purchase_invoice_draft_numbers` | Gap #73: `purchase_invoice_draft_seq` — a draft purchase invoice takes a temporary reference `DRAFT-000123`; its official number is allocated when it is posted, so a deleted draft leaves no gap (drafts made before keep their number) |
| `0153_flexible_purchase_returns` | Gap #72: a purchase return belongs to a supplier + warehouse (`supplier_id`, `warehouse_id`, `source_purchase_invoice_id`; `goods_receipt_id` optional) and its lines may come from several receipts; `purchase_return_lines.lots` (picked lots / serials); `purchase_return_draft_seq` — numbered at confirmation |
| `0154_returned_goods_condition` | Gap #88: `sales_return_lines.condition` (sellable / damaged / expired) and `disposition` (restock / quarantine / write_off); `purchase_returns.source_location` (stock / damaged) |
| `0155_treasury_access` | Gaps #97 / #101 / #104: `user_treasury_access` (user × treasury, `can_deposit` / `can_withdraw`), `users.default_treasury_id`; `treasuries_one_default` now per (branch, kind, currency) |
| `0156_cheque_events` | Gap #46: `cheque_events` (one row per cheque step: collected / collection_reversed / bounced / represented / cleared / clearing_reversed / details_changed; exactly one of `payment_received_id` / `supplier_payment_id`); `supplier_payments` status and `cheque_status` allow 'bounced'; events back-filled from current statuses |
| `0157_sales_commissions` | Reps' commissions (owner's decisions 2026-11-29): `commission_plans` (basis invoiced / collected, kind fixed / tiered, rate) + `commission_plan_tiers` (from achievement % → rate, applied to the whole base); `sales_reps.commission_plan_id` (replaces `commission_percentage`, dropped); `sales_rep_targets` (rep × month); `commission_sheets` (CS-, draft / approved / voided, one live per month) + `commission_sheet_lines` (base, target, achievement, rate, computed + hand adjustment = commission, branch split, settlement payroll / treasury, payment); `commission_payments` (CMP-, voidable); `hr_pay_adjustments` kind 'commission' + `commission_sheet_line_id`; `hr_payroll_lines.commission_minor`; accounts 5295 «عمولات مندوبي المبيعات» / 2111 «عمولات مستحقة للمندوبين» and their mappings; permissions `sales.commissions.view / manage / approve` |
| `0158_rep_vans` | Reps' vans, part 1 (owner's decisions 2026-11-30): `warehouses.kind` ('standard' / 'van') + `load_from_warehouse_id` (vans only, never itself); `sales_reps.van_warehouse_id` (one rep per van, unique); permission `inventory.van.use` (Owner); switch `sales.vans` seeded off |
| `0159_van_settlements` | Reps' vans, part 3 — the rep's settlement (VS-): `van_settlements` (one draft per van; count snapshot `count_at` from the last approved settlement's; the rep's box and its expected cash split into opening / collections / expenses / hand-overs / other; counted, hand-over and its box; cash / stock treatment rep / expense / paid; price basis; shortage cost and charge, surplus; loan; unload transfers; void) + `van_settlement_lines` (item / location / lot: opening, loaded, returned, sold, out, adjusted, expected, counted, unload, difference cost and charge) + `van_settlement_cheques`; `hr_loans.van_settlement_id` (a loan with no treasury; `hr_loans_paid_out` relaxed for it); `accounting_settings.other_income_account_id` (44); stock-adjustment reason «عجز عربيات المناديب»; permissions `inventory.van_settlements.manage / approve` (Owner) |
| `0160_fleet_vehicles` | Light fleet, part 1 (owner's design 2026-11-30): `vehicles` (plate unique, type, make / model / year, chassis / engine, fuel, tank, branch, status, owned / rented, `fixed_asset_id` owned only and unique, `warehouse_id` a van warehouse unique, `cost_center_id` made with the vehicle, odometer + its date) + `vehicle_drivers` (history, one open row per vehicle; employee or a name) + `vehicle_documents` (renewals: traffic licence / insurance / inspection / driver's licence / other, expiry, remind-before days, `renewed_by_id`) + `vehicle_odometer_readings` (manual / service / fuel / trip) + `vehicle_service_types` (6 seeded) + `vehicle_service_plans` (every km and / or months, remind km / days, baseline) + `vehicle_services` (MS-, done / voided) + `vehicle_service_items`; attachments on `vehicle` / `vehicle_document` / `vehicle_service`; permissions `fleet.view / manage / services.manage` (Owner); switch `fleet` seeded off |
| `0161_fleet_costs` | Light fleet, part 2 — the money side: accounts 5296 «وقود ومحروقات السيارات» / 5297 «صيانة وإصلاح السيارات» / 5298 «رخص وتأمين السيارات» (under 52) + treasury expense items of the same names; `fleet_settings` (one row: the item fuel / maintenance / licences use); `vehicle_fuel_logs` (FL-: litres, amount, odometer, station, driver, paid from a treasury or on account at a station supplier, `category_id`, `station_bill_id`, posted / voided with `void_date`); `fleet_station_bills` (SB-: station supplier, period, the station's invoice number, total, `fuel_log_ids` kept after a void, posted / voided); `vehicle_services` + `payment_method` (none / treasury / supplier), `treasury_id`, `category_id`, `void_date`; `vehicle_documents` + `cost_minor`, `currency`, `payment_method`, `treasury_id`, `supplier_id`, `category_id`, `branch_id`, `paid_date`, payment void columns; permission `fleet.fuel.record` (Owner); `fleet.services.manage` now also covers fuel and station bills |
| `0162_fleet_rent` | Light fleet, part 3a: `fleet_settings.rent_category_id` (default the existing item «إيجارات», 522); `vehicle_rent_contracts` (VR-, one not-ended contract per vehicle — partial unique; supplier = the lessor; start / planned end / return date; monthly amount; `auto_post` default off; status active / paused / ended); `vehicle_rent_contract_events` (created / amount_changed / paused / resumed / ended / auto_post_on / auto_post_off, effective date); `vehicle_rent_charges` (RT-, UNIQUE (contract, due date), draft / posted / voided / skipped). Numbering `fleet_rent_contract`, `fleet_rent_charge` |
| `0163_fleet_trips` | Light fleet, part 3b: `vehicle_trips` (TR-, planned / out / returned / cancelled, driver and helper as employee or name, optional rep, route, purpose, out / in time and odometer, one trip out per vehicle — partial unique); `vehicle_trip_deliveries` (delivery note, sequence, pending / delivered / returned, note). Permissions `fleet.trips.manage`, `fleet.trips.drive` (Owner). Numbering `vehicle_trip` |

## Groups
| Range | Area |
|---|---|
| 0001–0014 | Settings and Users & Permissions |
| 0015–0028 | Inventory core (warehouses, locations, units, landed costs, lots) |
| 0029–0038 | Purchases chain and the Outbox (0037) |
| 0039–0047, 0053 | Sales chain and ETA credentials |
| 0048–0058 | Accounting (chart, years / periods, journal, settings, cost centres, bank) |
| 0059–0064 | POS |
| 0065–0074 | Auth hardening (2FA, tokens), feature toggles, company profile, attachments, multi-currency |
| 0075–0088 | Inventory completion (product master, barcodes, lots on documents, counts, units, transfers, adjustments, images, outbox back-off) |
| 0089–0104 | Receipts to the GL, supplier payments, taxes, printing, opening balances, Treasury, debit notes, currencies, channels, variant prices, price lists, direct invoicing |
| 0105–0122 | Accounting completion, sales / purchases integrity, credit limit, reps, installments, cheques, POS ops, granular trade permissions, activity defaults, settings hub, price lists part 2 |
| 0123–0128 | HR & payroll |
| 0129–0132 | Stock movement date, branch dimension, rep ↔ employee, journal-line parties |
| 0133–0140 | Accounting phase (gross profit, depreciation, posting accounts, amortisation, permission levels, custody, liability deductions) + attendance_tracked |
| 0141–0145 | Corrections: payment void, financial credit / debit notes, purchase-invoice cancel, HR reversals |
| 0158–0159 | Reps' vans: part 1 (van warehouse, loads) and part 3 (the rep's settlement) |
| 0160–0163 | Light fleet: part 1 (the vehicle file, drivers, renewals, odometer, maintenance plans and log), part 2 (fuel, stations' bills, paid maintenance and renewals), part 3 (rent contracts and months, trips) |
| 0146–0157 | Sales role separation and reps' own records; append-only audit log; stored document totals; list indexes; purchase discounts; purchase invoice numbers at posting; flexible purchase returns; damaged / expired returns; treasury access per user and branch default boxes; cheque history and corrections; reps' commissions |
| 0164–0167 | Late-transfer days; rent month redo; the «عهد الموظفين» custody account (1110); users' last TOTP step (no code replay, security review 2026-12-09) |
| 0168 | Purchase expense accounts: a product category's account for its service items and a purchase invoice line's own account (accounting review A3) |
| 0169 | Landed costs: the source freight / customs bill line, the void (date, reason, who), and the on-hand quantity per allocation when spread (accounting review A2) |
| 0173 | Sales orders: the warehouse they are delivered from (reservation, gaps #93 / #35) and «close the rest» (`closed_at`, `closed_by_user_id`, `close_reason`, gap #90); partial index on open orders per warehouse |
| 0174 | Price lists by unit and date (gap #92): `price_list_items.unit_of_measure_id`, `valid_from`, `valid_to`; `price_lists.valid_from`, `valid_to`; unique key now per unit and dates |
| 0175 | Who collected a receipt (gap #95): `payments_received.collected_by_rep_id` (FK `sales_reps`, ON DELETE SET NULL) and its index; existing receipts take their customer's rep |
