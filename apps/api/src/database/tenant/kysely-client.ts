import { Kysely, PostgresDialect, type Generated } from 'kysely';
import { Pool, types, type CustomTypesConfig } from 'pg';

/**
 * Tenant-schema Kysely client factory (CLAUDE.md §2.2, §2.3).
 *
 * Kysely is used for ALL tenant-schema access — never Prisma, which is
 * reserved for the public/platform schema (see ../../../prisma/schema.prisma).
 * Each call connects to one tenant's own Postgres schema via `search_path`,
 * reflecting schema-per-tenant isolation at the connection level (§2.3):
 * no `tenant_id` column, no shared table.
 *
 * `TenantDatabase` grows one row-type entry per tenant-schema table, added
 * here as each table's migration is written (see ./migrations/). Row
 * shapes use snake_case to match the actual Postgres column names — Kysely
 * has no implicit camelCase mapping, and repositories map to camelCase
 * domain types explicitly at the infrastructure boundary.
 */
export interface SchemaMigrationsTable {
  id: string;
  migration_file: string;
  applied_at: Date;
}

export interface TenantSettingsTable {
  id: string;
  singleton: boolean;
  currency_code: string;
  company_name: string | null;
  address: string | null;
  tax_registration_number: string | null;
  /** Migration 0093 — printed company header. */
  commercial_register: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  logo_object_key: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0109 — 'off' | 'warn' | 'block' when a sale goes above a customer's credit limit. */
  credit_limit_mode: Generated<string>;
  /** Migration 0113 — the largest discount % a cashier gives without a supervisor (NULL = no limit). */
  pos_max_discount_percent: Generated<string | null>;
}

/** Migration 0098. */
export interface CurrenciesTable {
  code: string;
  name: string;
  symbol: string;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface BranchesTable {
  id: string;
  name: string;
  code: string;
  address: string | null;
  is_active: boolean;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the one main branch. */
  is_main: Generated<boolean>;
}

export interface NumberingSequencesTable {
  id: string;
  document_type: string;
  branch_id: string | null;
  prefix: string | null;
  next_number: number;
  padding_length: number;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface DocumentTemplatesTable {
  id: string;
  document_type: string;
  name: string;
  content: string;
  is_default: boolean;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface TaxRulesTable {
  id: string;
  name: string;
  rate: string;
  is_active: boolean;
  /** Migration 0091 — 'vat' | 'table' | 'withholding'. */
  kind: Generated<string>;
  eta_type: string | null;
  eta_subtype: string | null;
  /** Migration 0091 — 'sales' | 'purchases' | 'both'. */
  scope: Generated<string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CustomFieldDefinitionsTable {
  id: string;
  entity_type: string;
  field_key: string;
  label: string;
  field_type: string;
  options: unknown;
  is_required: boolean;
  display_order: number;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PermissionsTable {
  id: string;
  key: string;
  description: string;
  created_at: Generated<Date>;
}

export interface RolesTable {
  id: string;
  name: string;
  is_system: boolean;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface RolePermissionsTable {
  role_id: string;
  permission_id: string;
}

export interface UsersTable {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  role_id: string;
  is_active: boolean;
  // Optional TOTP two-factor auth (migration 0066) — see
  // TwoFactorService's class comment for the pending/enabled two-step
  // design totp_secret_encrypted/totp_enabled together encode.
  totp_secret_encrypted: string | null;
  totp_enabled: boolean;
  /** Migration 0167 — the last TOTP step signed in with (no code replay). */
  totp_last_step: Generated<string | null>;
  /** Migration 0113 — a supervisor's POS approval PIN (scrypt; older ones bcrypt — shared/auth/password-hash.ts). */
  pos_pin_hash: Generated<string | null>;
  /** Migration 0155 (gap #101): the user's own default treasury. */
  default_treasury_id: Generated<string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface UserBranchAccessTable {
  user_id: string;
  branch_id: string;
}

/** Migration 0155 (gap #104): the treasuries a user may receive into / pay out of. No rows → all of their branches'. */
/** Migration 0156 (gap #46): one row per step of a cheque's life, never updated. Exactly one of the two payment ids. */
export interface ChequeEventsTable {
  id: Generated<string>;
  payment_received_id: string | null;
  supplier_payment_id: string | null;
  action: 'collected' | 'collection_reversed' | 'bounced' | 'represented' | 'cleared' | 'clearing_reversed' | 'details_changed';
  event_date: string;
  treasury_id: string | null;
  reason: string | null;
  details: unknown | null;
  created_by_user_id: string | null;
  created_at: Generated<Date>;
}

export interface UserTreasuryAccessTable {
  user_id: string;
  treasury_id: string;
  can_deposit: Generated<boolean>;
  can_withdraw: Generated<boolean>;
}

export interface ApprovalChainsTable {
  id: string;
  user_id: string;
  manager_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AuditLogsTable {
  id: string;
  user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: unknown;
  created_at: Generated<Date>;
}

export interface RefreshTokensTable {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Generated<Date>;
}

export interface AccountActionTokensTable {
  id: string;
  user_id: string;
  token_hash: string;
  purpose: string;
  expires_at: Date;
  used_at: Date | null;
  created_at: Generated<Date>;
}

export interface UserBackupCodesTable {
  id: string;
  user_id: string;
  code_hash: string;
  used_at: Date | null;
  created_at: Generated<Date>;
}


export interface UnitsOfMeasureTable {
  id: string;
  name: string;
  symbol: string;
  base_unit_id: string | null;
  conversion_factor: string;
  is_active: boolean;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface WarehousesTable {
  id: string;
  name: string;
  code: string;
  address: string | null;
  branch_id: string;
  is_active: boolean;
  custom_fields: unknown;
  /** Migration 0158: 'standard' or 'van' (a rep's van). */
  kind: Generated<'standard' | 'van'>;
  /** Migration 0158: a van's default source warehouse for load requests. */
  load_from_warehouse_id: Generated<string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ProductsTable {
  id: string;
  code: string;
  name: string;
  description: string | null;
  unit_of_measure_id: string;
  track_variants: boolean;
  tracking_type: string;
  attributes: unknown;
  is_active: boolean;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0075 — 'stock' | 'service'. */
  item_type: Generated<string>;
  category_id: string | null;
  brand_id: string | null;
  sale_price_amount: string | null;
  sale_price_currency: string | null;
  purchase_price_amount: string | null;
  purchase_price_currency: string | null;
  /** Migration 0120 — the lowest sale price per base unit (NULL = none). */
  min_sale_price_amount: string | null;
  min_sale_price_currency: string | null;
  tax_rule_id: string | null;
}

/** Migration 0075. */
export interface InventorySettingsTable {
  id: string;
  singleton: Generated<boolean>;
  item_code_mode: Generated<string>;
  barcode_mode: Generated<string>;
  barcode_prefix: Generated<string>;
  /** Migration 0076 — scale (weighing) barcodes. */
  scale_barcode_enabled: Generated<boolean>;
  scale_barcode_prefix: Generated<string>;
  scale_item_code_length: Generated<number>;
  scale_value_type: Generated<string>;
  scale_value_decimals: Generated<number>;
  /** Migration 0097 — unit of a new product when none is chosen. */
  default_unit_of_measure_id: string | null;
  /** Migration 0164 — an «in transit» transfer is late after this many days (W7). */
  transfer_late_after_days: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0076 — extra / pack barcodes per variant. */
export interface ProductBarcodesTable {
  id: string;
  product_variant_id: string;
  barcode: string;
  quantity: Generated<string>;
  label: string | null;
  created_at: Generated<Date>;
}

/** Migration 0075. */
export interface ProductCategoriesTable {
  id: string;
  name: string;
  parent_id: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0135: posting accounts of the category (null = parent's, else the accounting default). */
  revenue_account_id: Generated<string | null>;
  cogs_account_id: Generated<string | null>;
  inventory_account_id: Generated<string | null>;
  /** Migration 0168: expense account of the category's service items on purchase invoices. */
  purchase_expense_account_id: Generated<string | null>;
}

/** Migration 0135: customer groups — a group may have its own receivable account. */
export interface CustomerGroupsTable {
  id: string;
  name: string;
  receivable_account_id: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0075. */
export interface ProductBrandsTable {
  id: string;
  name: string;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ProductVariantsTable {
  id: string;
  product_id: string;
  sku: string;
  attribute_values: unknown;
  barcode: string | null;
  is_active: boolean;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0101 — the variant's own prices (NULL = the product's). */
  sale_price_amount: string | null;
  sale_price_currency: string | null;
  purchase_price_amount: string | null;
  purchase_price_currency: string | null;
}

export interface WarehouseLocationsTable {
  id: string;
  warehouse_id: string;
  code: string;
  name: string;
  is_active: boolean;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockLevelsTable {
  id: string;
  product_variant_id: string;
  warehouse_id: string;
  location_id: string;
  quantity_on_hand: string;
  reorder_point: string | null;
  average_cost_amount: string;
  average_cost_currency: string;
  inventory_value_amount: Generated<string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockMovementsTable {
  id: string;
  product_variant_id: string;
  warehouse_id: string;
  location_id: string;
  movement_type: string;
  quantity: string;
  unit_cost_amount: string | null;
  unit_cost_currency: string | null;
  resulting_average_cost_amount: string;
  resulting_average_cost_currency: string;
  reference_type: string | null;
  reference_id: string | null;
  related_movement_id: string | null;
  stock_lot_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  total_cost_amount: string | null;
  /** Business date of the movement (the moving document's date) — see migration 0129. */
  movement_date: Generated<string>;
}

export interface StockCountsTable {
  id: string;
  count_number: string;
  kind: string;
  warehouse_id: string;
  status: Generated<string>;
  count_date: string | null;
  notes: string | null;
  created_by: string | null;
  posted_by: string | null;
  posted_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockCountLinesTable {
  id: string;
  stock_count_id: string;
  product_variant_id: string;
  location_id: string;
  lot_number: string | null;
  expiry_date: string | null;
  system_quantity: Generated<string>;
  counted_quantity: string | null;
  unit_cost_amount: string | null;
  unit_cost_currency: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ProductUnitsTable {
  id: string;
  product_id: string;
  unit_of_measure_id: string;
  factor: string;
  sale_price_amount: string | null;
  sale_price_currency: string | null;
  purchase_price_amount: string | null;
  purchase_price_currency: string | null;
  is_default_sale: Generated<boolean>;
  is_default_purchase: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockLotsTable {
  id: string;
  product_variant_id: string;
  lot_number: string;
  expiry_date: string | null;
  unit_cost_amount: string;
  unit_cost_currency: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockLotLevelsTable {
  id: string;
  stock_lot_id: string;
  location_id: string;
  warehouse_id: string;
  quantity_on_hand: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockLotConsumptionsTable {
  id: string;
  stock_movement_id: string;
  stock_lot_id: string;
  quantity: string;
  created_at: Generated<Date>;
}

export interface LandedCostsTable {
  id: string;
  total_cost_amount: string;
  total_cost_currency: string;
  allocation_method: string;
  reference_type: string | null;
  reference_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  /** Migration 0169 — the bill line it comes from, and its void. */
  source_purchase_invoice_line_id: Generated<string | null>;
  voided_at: Generated<Date | null>;
  voided_by: Generated<string | null>;
  void_date: Generated<string | null>;
  void_reason: Generated<string | null>;
}

export interface LandedCostAllocationsTable {
  id: string;
  landed_cost_id: string;
  stock_movement_id: string;
  product_variant_id: string;
  location_id: string;
  warehouse_id: string;
  allocated_amount_amount: string;
  allocated_amount_currency: string;
  resulting_average_cost_amount: string;
  resulting_average_cost_currency: string;
  expensed_amount: Generated<string>;
  created_at: Generated<Date>;
  /** Migration 0169 — quantity on hand at the (variant, location) when the cost was spread. */
  on_hand_at_apply: Generated<string | null>;
}

export interface SuppliersTable {
  id: string;
  /** Migration 0115 — default supplier price list (kind 'purchase'); null = normal purchase prices. */
  price_list_id: Generated<string | null>;
  name: string;
  code: string;
  contact_person: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  tax_number: string | null;
  /** Migration 0091 — withholding rule applied by default on this party's invoices. */
  withholding_tax_rule_id: string | null;
  default_currency: string;
  payment_terms_days: number | null;
  notes: string | null;
  is_active: boolean;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0094 — signed, minor units; see that migration for the sign convention. */
  opening_balance_amount: Generated<string>;
  opening_balance_currency: string | null;
  opening_balance_date: string | null;
}

export interface CustomersTable {
  id: string;
  name: string;
  code: string;
  customer_type: string;
  contact_person: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  tax_number: string | null;
  /** Migration 0091 — withholding rule applied by default on this party's invoices. */
  withholding_tax_rule_id: string | null;
  default_currency: string;
  payment_terms_days: number | null;
  notes: string | null;
  is_active: boolean;
  /** Migration 0063 — POS feature Stage 2's Walk-in Customer. At most one TRUE row per tenant (partial UNIQUE index). */
  is_system_default: boolean;
  /** Migration 0102 — default price list (NULL = the items' normal prices). */
  price_list_id: Generated<string | null>;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0094 — signed, minor units; see that migration for the sign convention. */
  opening_balance_amount: Generated<string>;
  opening_balance_currency: string | null;
  opening_balance_date: string | null;
  /** Migration 0109 — minor units of default_currency; NULL = unlimited. */
  credit_limit_amount: Generated<string | null>;
  /** Migration 0172 — storefront minimum order, minor units of default_currency; NULL = the shop default. */
  minimum_order_amount: Generated<string | null>;
  /** Migration 0110 — default sales rep. */
  sales_rep_id: Generated<string | null>;
  /** Migration 0135 — its customer group (receivable account). */
  customer_group_id: Generated<string | null>;
}

export interface SalesOrdersTable {
  id: string;
  so_number: string;
  customer_id: string;
  source_quotation_id: string | null;
  status: string;
  /** Migration 0062 — POS feature Stage 2. Null for orders created before that migration. */
  currency: string | null;
  discount_type: string | null;
  /** NUMERIC(6,3) — string in/out, same convention as TaxRulesTable.rate. */
  discount_percentage: string | null;
  discount_fixed_amount: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** POS checkout idempotency key (migration 0107). */
  pos_checkout_id: Generated<string | null>;
  /** Migration 0110 — sales rep the order counts for. */
  sales_rep_id: Generated<string | null>;
  /** Migration 0113 — the POS shift this sale was rung up in. */
  pos_session_id: Generated<string | null>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0171: 'manual' | 'storefront'; the storefront's order number and Idempotency-Key. */
  source: Generated<string>;
  external_ref: Generated<string | null>;
  external_key: Generated<string | null>;
  /** Migration 0173: the warehouse the order is promised from (stock reservation, gap #93). */
  warehouse_id: Generated<string | null>;
  /** Migration 0173: «close the rest» (gap #90) — what is not delivered yet is no longer owed. */
  closed_at: Generated<Date | null>;
  closed_by_user_id: Generated<string | null>;
  close_reason: Generated<string | null>;
}

export interface SalesOrderLinesTable {
  id: string;
  sales_order_id: string;
  product_variant_id: string;
  quantity: string;
  unit_price_amount: string;
  unit_price_currency: string;
  /** Migration 0062 — POS feature Stage 2. */
  discount_type: string | null;
  discount_percentage: string | null;
  discount_fixed_amount: string | null;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
}

export interface DeliveriesTable {
  id: string;
  delivery_number: string;
  sales_order_id: string;
  warehouse_id: string;
  status: string;
  delivery_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0104 — the sales invoice that made this delivery (direct invoicing); NULL = by hand / POS. */
  source_sales_invoice_id: Generated<string | null>;
}

export interface DeliveryLinesTable {
  id: string;
  delivery_id: string;
  sales_order_line_id: string;
  product_variant_id: string;
  quantity_delivered: string;
  notes: string | null;
  /** Migration 0077 — lot/serial split of this line (JSON array). */
  lot_allocations: Generated<unknown>;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
}

export interface SalesInvoicesTable {
  id: string;
  invoice_number: string;
  sales_order_id: string;
  status: string;
  invoice_date: string | null;
  due_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0092 — unit prices include VAT/table tax. */
  prices_include_tax: Generated<boolean>;
  /** Migration 0099 — the sales channel (Jumia, Noon…) and the platform's own order number. */
  sales_channel_id: string | null;
  external_reference: string | null;
  /** Migration 0110 — sales rep the invoice counts for. */
  sales_rep_id: Generated<string | null>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0148: stored totals, kept by a trigger on the line table (minor units; NULL with no lines). */
  total_currency: Generated<string | null>;
  net_total: Generated<string | null>;
  table_tax_total: Generated<string | null>;
  vat_total: Generated<string | null>;
  withholding_total: Generated<string | null>;
  grand_total: Generated<string | null>;
}

/** Migration 0110 — sales representatives. */
/** HR (migration 0123). */
export interface HrDepartmentsTable {
  id: string;
  name: string;
  parent_id: string | null;
  manager_id: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface HrJobTitlesTable {
  id: string;
  name: string;
  description: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface EmployeesTable {
  id: string;
  code: string;
  full_name: string;
  national_id: string | null;
  /** DATE columns come back as 'YYYY-MM-DD' strings (pg type parser, see createTenantKyselyClient). */
  national_id_expiry: string | null;
  gender: string | null;
  birth_date: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  branch_id: string | null;
  department_id: string | null;
  job_title_id: string | null;
  manager_id: string | null;
  user_id: string | null;
  /** Migration 0125. */
  shift_id: Generated<string | null>;
  attendance_code: Generated<string | null>;
  /** Migration 0140: false = doesn't use the fingerprint (reps, drivers) — no attendance days. */
  attendance_tracked: Generated<boolean>;
  hire_date: string;
  employment_type: Generated<string>;
  status: Generated<string>;
  termination_date: string | null;
  termination_reason: string | null;
  payment_method: Generated<string>;
  bank_name: string | null;
  bank_account: string | null;
  notes: string | null;
  custom_fields: Generated<unknown>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface HrSalaryComponentsTable {
  id: string;
  name: string;
  kind: string;
  calculation: string;
  /** BIGINT — string out. */
  default_amount_minor: string | null;
  /** NUMERIC(7,3) — string out. */
  default_percent: string | null;
  is_active: Generated<boolean>;
  /** Migration 0139: a deduction owed to a third party (social insurance, tax…) → its liability account. */
  liability_account_id: Generated<string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface HrEmployeeSalariesTable {
  id: string;
  employee_id: string;
  effective_from: string;
  basic_minor: string;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface HrEmployeeSalaryLinesTable {
  id: string;
  salary_id: string;
  component_id: string;
  amount_minor: string | null;
  percent: string | null;
}

export interface HrShiftsTable {
  id: string;
  name: string;
  start_minute: number;
  end_minute: number;
  grace_minutes: Generated<number>;
  break_minutes: Generated<number>;
  weekly_off_days: Generated<number[]>;
  is_default: Generated<boolean>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface HrPublicHolidaysTable {
  id: string;
  holiday_date: string;
  name: string;
  created_at: Generated<Date>;
}

export interface HrAttendanceImportsTable {
  id: string;
  file_name: string;
  rows_total: number;
  rows_imported: number;
  imported_by: string | null;
  created_at: Generated<Date>;
}

export interface HrAttendancePunchesTable {
  id: string;
  employee_id: string;
  /** TIMESTAMP (device wall clock). Written as 'YYYY-MM-DD HH:MM:SS'; always read through to_char(). */
  punched_at: string;
  import_id: string | null;
}

export interface HrAttendanceDaysTable {
  id: string;
  employee_id: string;
  work_date: string;
  status: string;
  check_in_minute: number | null;
  check_out_minute: number | null;
  missing_punch: Generated<boolean>;
  worked_minutes: Generated<number>;
  late_minutes: Generated<number>;
  early_leave_minutes: Generated<number>;
  overtime_minutes: Generated<number>;
  is_manual: Generated<boolean>;
  note: string | null;
  /** Migration 0126 — the approved leave this day belongs to. */
  leave_request_id: Generated<string | null>;
  updated_at: Generated<Date>;
}

export interface HrLeaveTypesTable {
  id: string;
  name: string;
  pay_percent: Generated<number>;
  has_balance: Generated<boolean>;
  /** NUMERIC(5,1) — string out. */
  annual_days: string | null;
  max_carry_over: Generated<string>;
  parent_type_id: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface HrLeaveBalancesTable {
  id: string;
  employee_id: string;
  leave_type_id: string;
  year: number;
  entitled: string;
  carried_over: Generated<string>;
  adjustment: Generated<string>;
  note: string | null;
  updated_at: Generated<Date>;
}

export interface HrLeaveRequestsTable {
  id: string;
  number: string;
  employee_id: string;
  leave_type_id: string;
  start_date: string;
  end_date: string;
  half_day: Generated<boolean>;
  days: string;
  reason: string | null;
  status: Generated<string>;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface HrLoansTable {
  id: string;
  number: string;
  employee_id: string;
  amount_minor: string;
  currency: string;
  first_month: string;
  reason: string | null;
  status: Generated<string>;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  treasury_id: string | null;
  disbursed_on: string | null;
  disbursed_by: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  /** Migration 0145: set when voided. */
  void_date: string | null;
  void_reason: string | null;
  voided_at: Date | null;
  voided_by: string | null;
  /** Migration 0159: a shortage charged to the rep by a van settlement (no treasury then). */
  van_settlement_id: Generated<string | null>;
}

/** Migration 0159 — the rep's van settlement (VS-). Money columns are minor units (BIGINT as string). */
export interface VanSettlementsTable {
  id: string;
  number: string;
  van_warehouse_id: string;
  sales_rep_id: string;
  branch_id: string | null;
  status: Generated<string>;
  settlement_date: string;
  period_from: Date | null;
  count_at: Date;
  currency: string;
  cash_treasury_id: string | null;
  cash_opening_minor: Generated<string>;
  cash_collections_minor: Generated<string>;
  cash_expenses_minor: Generated<string>;
  cash_handed_over_minor: Generated<string>;
  cash_other_minor: Generated<string>;
  cash_expected_minor: Generated<string>;
  cash_counted_minor: string | null;
  hand_over_minor: Generated<string>;
  hand_over_treasury_id: string | null;
  cash_treatment: string | null;
  stock_treatment: string | null;
  stock_price_basis: string | null;
  stock_shortage_cost_minor: Generated<string>;
  stock_shortage_charge_minor: Generated<string>;
  stock_surplus_cost_minor: Generated<string>;
  employee_id: string | null;
  loan_minor: Generated<string>;
  loan_installments: number | null;
  loan_first_month: string | null;
  unload_transfer_id: string | null;
  unload_damaged_transfer_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  approved_by: string | null;
  approved_at: Date | null;
  void_date: string | null;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
}

/** Migration 0159. Quantities are NUMERIC(18,4) strings. */
export interface VanSettlementLinesTable {
  id: string;
  settlement_id: string;
  product_variant_id: string;
  location_id: string;
  lot_number: string | null;
  expiry_date: string | null;
  opening: Generated<string>;
  loaded: Generated<string>;
  returned: Generated<string>;
  sold: Generated<string>;
  transferred_out: Generated<string>;
  adjusted: Generated<string>;
  expected: Generated<string>;
  counted: string | null;
  unload: Generated<string>;
  difference_cost_minor: string | null;
  difference_charge_minor: string | null;
  added_by_hand: Generated<boolean>;
}

/** Migration 0159. */
export interface VanSettlementChequesTable {
  settlement_id: string;
  payment_received_id: string;
  handed_over: Generated<boolean>;
}

export interface HrLoanInstallmentsTable {
  id: string;
  loan_id: string;
  sequence: number;
  due_month: string;
  amount_minor: string;
  paid_minor: Generated<string>;
}

export interface HrLoanRepaymentsTable {
  id: string;
  number: string;
  loan_id: string;
  treasury_id: string;
  repaid_on: string;
  amount_minor: string;
  currency: string;
  created_by: string | null;
  created_at: Generated<Date>;
  /** Migration 0145: posted | voided. */
  status: Generated<string>;
  /** Migration 0145: set when voided. */
  void_date: string | null;
  void_reason: string | null;
  voided_at: Date | null;
  voided_by: string | null;
}

/** Migration 0145: which payroll line or cash repayment paid how much of an installment. */
export interface HrLoanSettlementsTable {
  id: string;
  installment_id: string;
  amount_minor: string;
  payroll_line_id: string | null;
  repayment_id: string | null;
  created_at: Generated<Date>;
}

export interface HrPayAdjustmentsTable {
  id: string;
  employee_id: string;
  kind: string;
  pay_month: string;
  amount_minor: string | null;
  /** NUMERIC(5,2) — string out. */
  days: string | null;
  reason: string;
  payroll_run_id: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  /** Migration 0157: kind 'commission' — the approved commission sheet line it pays. */
  commission_sheet_line_id: Generated<string | null>;
}

export interface HrPayrollRunsTable {
  id: string;
  number: string;
  pay_month: string;
  branch_id: string | null;
  department_id: string | null;
  status: Generated<string>;
  currency: string;
  notes: string | null;
  skipped_employees: Generated<string[]>;
  posted_by: string | null;
  posted_at: Date | null;
  created_by: string | null;
  created_at: Generated<Date>;
  /** Migration 0145: a reversed run (status 'reversed') and the run it corrects. */
  reversal_date: string | null;
  reversal_reason: string | null;
  reversed_at: Date | null;
  reversed_by: string | null;
  replaces_run_id: string | null;
}

export interface HrPayrollLinesTable {
  id: string;
  run_id: string;
  employee_id: string;
  pay_month: string;
  basic_minor: Generated<string>;
  allowances_minor: Generated<string>;
  overtime_minor: Generated<string>;
  bonuses_minor: Generated<string>;
  /** Migration 0157: sales commissions paid through this payslip (part of gross; booked to commissions payable). */
  commission_minor: Generated<string>;
  gross_minor: Generated<string>;
  component_deductions_minor: Generated<string>;
  absence_minor: Generated<string>;
  late_minor: Generated<string>;
  unpaid_leave_minor: Generated<string>;
  penalties_minor: Generated<string>;
  loan_minor: Generated<string>;
  net_minor: Generated<string>;
  /** Salary cost for the books: net + loan. */
  expense_minor: Generated<string>;
  manual_adjustment_minor: Generated<string>;
  manual_adjustment_note: string | null;
  overridden: Generated<string[]>;
  details: Generated<unknown>;
  warnings: Generated<string[]>;
  payment_id: string | null;
  /** Migration 0145: the line belongs to a reversed run and no longer holds the employee's month. */
  reversed: Generated<boolean>;
}

export interface HrPayrollPaymentsTable {
  id: string;
  number: string;
  run_id: string;
  treasury_id: string;
  paid_on: string;
  amount_minor: string;
  currency: string;
  line_count: number;
  created_by: string | null;
  created_at: Generated<Date>;
  /** Migration 0145: posted | voided, and the lines it paid (kept after a void clears their payment_id). */
  status: Generated<string>;
  line_ids: Generated<string[]>;
  /** Migration 0145: set when voided. */
  void_date: string | null;
  void_reason: string | null;
  voided_at: Date | null;
  voided_by: string | null;
}

export interface SalesRepsTable {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  user_id: string | null;
  /** The HR employee this rep is (migration 0131, optional). */
  employee_id: Generated<string | null>;
  /** Migration 0157: the rep's commission plan (one at a time). */
  commission_plan_id: Generated<string | null>;
  /** Migration 0158: the rep's van (a warehouse of kind 'van'), one rep per van. */
  van_warehouse_id: Generated<string | null>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0157 — reps' commissions. */
export interface CommissionPlansTable {
  id: string;
  name: string;
  basis: string;
  kind: string;
  /** NUMERIC(6,3) — string in/out; fixed plans only. */
  rate: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CommissionPlanTiersTable {
  id: string;
  plan_id: string;
  /** NUMERIC(7,2) — string out. */
  from_percent: string;
  /** NUMERIC(6,3) — string out. */
  rate: string;
}

export interface SalesRepTargetsTable {
  id: string;
  sales_rep_id: string;
  month: string;
  target_minor: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CommissionSheetsTable {
  id: string;
  number: string;
  month: string;
  status: Generated<string>;
  currency: string;
  notes: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  void_date: string | null;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CommissionSheetLinesTable {
  id: string;
  sheet_id: string;
  sales_rep_id: string;
  employee_id: string | null;
  plan_id: string | null;
  plan_name: string;
  basis: string;
  kind: string;
  base_minor: string;
  document_count: Generated<number>;
  target_minor: string | null;
  /** NUMERIC(9,2) — string out. */
  achievement_percent: string | null;
  /** NUMERIC(6,3) — string out. */
  rate: string;
  computed_minor: string;
  adjustment_minor: Generated<string>;
  adjustment_note: string | null;
  commission_minor: string;
  /** [{ branchId, baseMinor }] — the base per branch, for the expense split. */
  branch_split: Generated<unknown>;
  warnings: Generated<string[]>;
  settlement: string | null;
  payment_id: string | null;
}

export interface CommissionPaymentsTable {
  id: string;
  number: string;
  sheet_id: string;
  treasury_id: string;
  paid_on: string;
  amount_minor: string;
  currency: string;
  line_ids: string[];
  status: Generated<string>;
  void_date: string | null;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

/** Migration 0099. */
export interface SalesChannelsTable {
  id: string;
  code: string;
  name: string;
  kind: Generated<string>;
  customer_id: string | null;
  treasury_id: string | null;
  warehouse_id: string | null;
  is_active: Generated<boolean>;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0102 — price lists (wholesale, retail…). */
export interface PriceListsTable {
  id: string;
  name: string;
  currency: string;
  /** NUMERIC(5,2) — comes back as a string. */
  discount_percent: Generated<string>;
  is_active: Generated<boolean>;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0115 — 'sale' (customers, sales documents) or 'purchase' (suppliers, purchase documents). */
  kind: Generated<'sale' | 'purchase'>;
  /** Migration 0122 — signed % on the normal price (− discount, + markup); replaces discount_percent. */
  adjust_percent: Generated<string>;
  /** Migration 0174 — the list applies only between these dates (inclusive); NULL = open. */
  valid_from: Generated<string | Date | null>;
  valid_to: Generated<string | Date | null>;
}

/** Migration 0122 — a % per category inside a price list. */
export interface PriceListCategoryRulesTable {
  id: string;
  price_list_id: string;
  category_id: string;
  /** NUMERIC(6,2), signed. */
  adjust_percent: string;
}

export interface PriceListItemsTable {
  id: string;
  price_list_id: string;
  product_id: string;
  /** NULL = every variant of the product. */
  product_variant_id: string | null;
  /** NUMERIC(18,3), base units — the break this price starts at. */
  min_quantity: Generated<string>;
  price_amount: string;
  /** Migration 0174 — the unit this price is for (min_quantity then counts that unit); NULL = the base unit. */
  unit_of_measure_id: Generated<string | null>;
  /** Migration 0174 — a temporary offer's dates (inclusive); NULL = open. */
  valid_from: Generated<string | Date | null>;
  valid_to: Generated<string | Date | null>;
}

export interface ChannelSettlementsTable {
  id: string;
  settlement_number: string;
  sales_channel_id: string;
  status: Generated<string>;
  statement_date: string;
  period_from: string | null;
  period_to: string | null;
  statement_reference: string | null;
  currency: string;
  payment_received_id: string | null;
  notes: string | null;
  created_by_user_id: string | null;
  posted_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
}

export interface ChannelSettlementLinesTable {
  id: string;
  channel_settlement_id: string;
  line_number: number;
  kind: string;
  external_reference: string | null;
  description: string | null;
  amount: string;
  sales_invoice_id: string | null;
  category_id: string | null;
}

export interface SalesInvoiceLinesTable {
  id: string;
  sales_invoice_id: string;
  sales_order_line_id: string;
  product_variant_id: string;
  quantity_invoiced: string;
  unit_price_amount: string;
  unit_price_currency: string;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  /** Migration 0092 — line net (null on older lines = unit price × quantity) and tax snapshot. */
  net_amount: string | null;
  taxes: Generated<unknown>;
}

export interface PaymentsReceivedTable {
  id: string;
  payment_number: string;
  customer_id: string;
  status: string;
  payment_date: string | null;
  payment_method: string;
  reference_number: string | null;
  amount_amount: string;
  amount_currency: string;
  notes: string | null;
  custom_fields: unknown;
  /** Migration 0060 — tags a payment as recorded within a POS cash session; null for every non-POS payment. */
  pos_session_id: string | null;
  /** Migration 0095 (was bank_account_id, 0089) — the treasury the money went into. */
  treasury_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0112 — a cheque receipt (payment_method 'check'). */
  cheque_number: Generated<string | null>;
  cheque_bank: Generated<string | null>;
  cheque_due_date: Generated<string | null>;
  cheque_status: Generated<string | null>;
  cheque_status_date: Generated<string | null>;
  cheque_endorsed_to_payment_id: Generated<string | null>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0135 — settlement (early-payment) discount: Σ of its allocations' discounts. */
  settlement_discount_amount: Generated<string>;
  /** Migration 0141: a posted payment voided by a reversing entry (#87 / #69). */
  void_date: Generated<string | null>;
  void_reason: Generated<string | null>;
  voided_at: Generated<Date | null>;
  voided_by: Generated<string | null>;
  /** Migration 0175 — the rep who collected it (gap #95); NULL = nobody. */
  collected_by_rep_id: Generated<string | null>;
}

/** Migration 0111 — installment schedule (التقسيط) of a sales invoice. */
export interface SalesInvoiceInstallmentsTable {
  id: Generated<string>;
  sales_invoice_id: string;
  sequence: number;
  due_date: string;
  amount_amount: string;
  amount_currency: string;
  notes: string | null;
  created_at: Generated<Date>;
}

export interface PaymentAllocationsTable {
  id: string;
  payment_received_id: string;
  sales_invoice_id: string;
  allocated_amount_amount: string;
  allocated_amount_currency: string;
  created_at: Generated<Date>;
  /** Migration 0135 — part of allocated_amount that is a settlement discount, not cash. */
  settlement_discount_amount: Generated<string>;
}

/** Migration 0090 — Supplier Payments (Purchases mirror of payments_received). */
export interface SupplierPaymentsTable {
  id: string;
  payment_number: string;
  supplier_id: string;
  status: string;
  payment_date: string | null;
  payment_method: string;
  reference_number: string | null;
  amount_amount: string;
  amount_currency: string;
  /** Migration 0095 (was bank_account_id) — the treasury the money was paid from. */
  treasury_id: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0112 — an issued cheque (payment_method 'check'), or a customer cheque endorsed over. */
  cheque_number: Generated<string | null>;
  cheque_bank: Generated<string | null>;
  cheque_due_date: Generated<string | null>;
  cheque_status: Generated<string | null>;
  cheque_status_date: Generated<string | null>;
  endorsed_cheque_id: Generated<string | null>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0141: a posted payment voided by a reversing entry (#87 / #69). */
  void_date: Generated<string | null>;
  void_reason: Generated<string | null>;
  voided_at: Generated<Date | null>;
  voided_by: Generated<string | null>;
  /** Migration 0151 — settlement (early-payment) discount: Σ of its allocations' discounts. */
  settlement_discount_amount: Generated<string>;
}

export interface SupplierPaymentAllocationsTable {
  id: string;
  supplier_payment_id: string;
  purchase_invoice_id: string;
  allocated_amount_amount: string;
  allocated_amount_currency: string;
  created_at: Generated<Date>;
  /** Migration 0151 — part of allocated_amount that is a settlement discount, not cash. */
  settlement_discount_amount: Generated<string>;
}

export interface SalesReturnsTable {
  id: string;
  return_number: string;
  delivery_id: string;
  status: string;
  return_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** The marketplace settlement whose refund opened this return (migration 0108). */
  channel_settlement_id: Generated<string | null>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
}

export interface SalesReturnLinesTable {
  id: string;
  sales_return_id: string;
  delivery_line_id: string;
  product_variant_id: string;
  quantity_returned: string;
  reason: string | null;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  /** Migration 0154 (gap #88): the goods' condition and what happens to them. */
  condition: Generated<string>;
  disposition: Generated<string>;
}

export interface SalesCreditNotesTable {
  id: string;
  credit_note_number: string;
  sales_return_id: string;
  customer_id: string;
  currency: string;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0148: stored totals, kept by a trigger on the line table (minor units; NULL with no lines). */
  total_currency: Generated<string | null>;
  net_total: Generated<string | null>;
  table_tax_total: Generated<string | null>;
  vat_total: Generated<string | null>;
  withholding_total: Generated<string | null>;
  grand_total: Generated<string | null>;
}

export interface SalesCreditNoteLinesTable {
  id: string;
  sales_credit_note_id: string;
  sales_return_line_id: string;
  product_variant_id: string;
  quantity: string;
  unit_price_amount: string;
  unit_price_currency: string;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  /** Migration 0092 — line net (null on older lines = unit price × quantity) and tax snapshot. */
  net_amount: string | null;
  taxes: Generated<unknown>;
}

export interface QuotationsTable {
  id: string;
  quotation_number: string;
  customer_id: string;
  status: string;
  valid_until_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
}

export interface QuotationLinesTable {
  id: string;
  quotation_id: string;
  product_variant_id: string;
  quantity: string;
  unit_price_amount: string;
  unit_price_currency: string;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
}

export interface EtaCredentialsTable {
  id: string;
  singleton: boolean;
  client_id: string | null;
  client_secret_encrypted: string | null;
  tax_registration_number: string | null;
  environment: string;
  document_version: string;
  is_enabled: boolean;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PurchaseRequisitionsTable {
  id: string;
  requisition_number: string;
  requested_by: string;
  branch_id: string | null;
  status: string;
  needed_by_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PurchaseRequisitionLinesTable {
  id: string;
  requisition_id: string;
  product_variant_id: string;
  quantity: string;
  notes: string | null;
  created_at: Generated<Date>;
}

export interface RequestForQuotationsTable {
  id: string;
  rfq_number: string;
  source_requisition_id: string | null;
  status: string;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface RfqLinesTable {
  id: string;
  rfq_id: string;
  product_variant_id: string;
  quantity: string;
  notes: string | null;
  created_at: Generated<Date>;
}

export interface RfqSuppliersTable {
  id: string;
  rfq_id: string;
  supplier_id: string;
  created_at: Generated<Date>;
}

export interface SupplierQuotationsTable {
  id: string;
  rfq_id: string;
  supplier_id: string;
  status: string;
  valid_until: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SupplierQuotationLinesTable {
  id: string;
  quotation_id: string;
  product_variant_id: string;
  quantity: string;
  unit_price_amount: string;
  unit_price_currency: string;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
}

export interface PurchaseOrdersTable {
  id: string;
  po_number: string;
  supplier_id: string;
  source_quotation_id: string | null;
  status: string;
  expected_delivery_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0114 — the direct purchase invoice that made this order for itself; NULL = made by hand. */
  source_purchase_invoice_id: Generated<string | null>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  currency: Generated<string | null>;
  /** Migration 0151 — purchase discounts (gap #71). */
  discount_type: Generated<string | null>;
  discount_percentage: Generated<string | null>;
  discount_fixed_amount: Generated<string | null>;
}

export interface PurchaseOrderLinesTable {
  id: string;
  purchase_order_id: string;
  product_variant_id: string;
  quantity: string;
  unit_price_amount: string;
  unit_price_currency: string;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  /** Migration 0151 — purchase discounts (gap #71). */
  discount_type: Generated<string | null>;
  discount_percentage: Generated<string | null>;
  discount_fixed_amount: Generated<string | null>;
}

export interface GoodsReceiptsTable {
  id: string;
  receipt_number: string;
  purchase_order_id: string;
  warehouse_id: string;
  status: string;
  received_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  exchange_rate: string | null;
  /** Migration 0103 — the purchase invoice that made this receipt (direct invoicing); NULL = made by hand. */
  source_purchase_invoice_id: Generated<string | null>;
}

export interface GoodsReceiptLinesTable {
  id: string;
  goods_receipt_id: string;
  purchase_order_line_id: string;
  product_variant_id: string;
  quantity_received: string;
  unit_cost_amount: string;
  unit_cost_currency: string;
  notes: string | null;
  /** Migration 0077 — lot/serial split of this line (JSON array). */
  lot_allocations: Generated<unknown>;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
}

export interface PurchaseReturnsTable {
  id: string;
  return_number: string;
  /** Migration 0153 (gap #72): set only when every line comes from this one receipt. */
  goods_receipt_id: string | null;
  /** Migration 0153: the supplier and the warehouse the goods leave from. */
  supplier_id: string;
  warehouse_id: string;
  /** Migration 0153: the invoice the return was made from, if any. */
  source_purchase_invoice_id: string | null;
  /** Migration 0154 (gap #88): sellable stock (DEFAULT location) or the damaged location. */
  source_location: Generated<string>;
  status: string;
  return_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
}

/** Migration 0096 — debit note issued with a confirmed purchase return (invoiced part only). */
export interface PurchaseDebitNotesTable {
  id: string;
  debit_note_number: string;
  purchase_return_id: string;
  supplier_id: string;
  debit_note_date: string;
  currency: string;
  created_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0148: stored totals, kept by a trigger on the line table (minor units; NULL with no lines). */
  total_currency: Generated<string | null>;
  net_total: Generated<string | null>;
  table_tax_total: Generated<string | null>;
  vat_total: Generated<string | null>;
  withholding_total: Generated<string | null>;
  grand_total: Generated<string | null>;
}

export interface PurchaseDebitNoteLinesTable {
  id: string;
  purchase_debit_note_id: string;
  purchase_return_line_id: string;
  purchase_order_line_id: string;
  product_variant_id: string;
  /** Base units (the return line's quantity × unit factor, capped at what was invoiced). */
  base_quantity: string;
  net_amount: string;
  taxes: Generated<unknown>;
}

export interface PurchaseReturnLinesTable {
  id: string;
  purchase_return_id: string;
  goods_receipt_line_id: string;
  product_variant_id: string;
  quantity_returned: string;
  reason: string | null;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  /** Migration 0153 (gap #72): lots / serials picked (line unit); empty = Inventory picks. */
  lots: Generated<unknown>;
}

export interface OutboxEventsTable {
  id: string;
  event_type: string;
  payload: unknown;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: Generated<Date>;
  processed_at: Date | null;
  claimed_at: Date | null;
  /** Migration 0087 — earliest time a failed attempt may be retried. */
  next_attempt_at: Date | null;
}

export interface PurchaseInvoicesTable {
  id: string;
  invoice_number: string;
  supplier_invoice_number: string | null;
  purchase_order_id: string;
  status: string;
  invoice_date: string | null;
  due_date: string | null;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0092 — unit prices include VAT/table tax. */
  prices_include_tax: Generated<boolean>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0144: cancelled by a full return + debit note (#69). */
  void_date: Generated<string | null>;
  void_reason: Generated<string | null>;
  voided_at: Generated<Date | null>;
  voided_by: Generated<string | null>;
  /** Migration 0148: stored totals, kept by a trigger on the line table (minor units; NULL with no lines). */
  total_currency: Generated<string | null>;
  net_total: Generated<string | null>;
  table_tax_total: Generated<string | null>;
  vat_total: Generated<string | null>;
  withholding_total: Generated<string | null>;
  grand_total: Generated<string | null>;
  currency: Generated<string | null>;
  /** Migration 0151 — purchase discounts (gap #71). */
  discount_type: Generated<string | null>;
  discount_percentage: Generated<string | null>;
  discount_fixed_amount: Generated<string | null>;
}

export interface PurchaseInvoiceLinesTable {
  id: string;
  purchase_invoice_id: string;
  purchase_order_line_id: string;
  product_variant_id: string;
  quantity_invoiced: string;
  unit_price_amount: string;
  unit_price_currency: string;
  notes: string | null;
  created_at: Generated<Date>;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  /** Migration 0092 — line net (null on older lines = unit price × quantity) and tax snapshot. */
  net_amount: string | null;
  taxes: Generated<unknown>;
  /** Migration 0151 — purchase discounts (gap #71). */
  discount_type: Generated<string | null>;
  discount_percentage: Generated<string | null>;
  discount_fixed_amount: Generated<string | null>;
  /** Migration 0168 — the line's own expense account (service items only; null = category / default). */
  expense_account_id: Generated<string | null>;
}

/**
 * attachments (claude/attachments-strategy.md, confirmed 2026-09-12).
 * entity_type/entity_id form a polymorphic reference to a row in one of
 * several other tables (whichever entity_type names) — deliberately NOT
 * a real FK, since a single column pair can't target more than one
 * table; the whitelist itself is enforced both here at the app layer
 * (ATTACHMENT_ENTITY_TYPES) and as a DB CHECK constraint in migration
 * 0071. uploaded_by IS a real FK to users (never polymorphic).
 */
export interface AttachmentsTable {
  id: string;
  entity_type: string;
  entity_id: string;
  file_name: string;
  storage_key: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by: string;
  created_at: Generated<Date>;
}

/** Migration 0083 — warehouse transfer document. */
export interface StockTransfersTable {
  id: string;
  transfer_number: string;
  status: Generated<string>;
  from_warehouse_id: string;
  from_location_id: string;
  to_warehouse_id: string;
  to_location_id: string;
  transfer_date: Generated<string>;
  notes: string | null;
  created_by: string | null;
  dispatched_by: string | null;
  dispatched_at: Date | null;
  received_by: string | null;
  received_at: Date | null;
  cancelled_by: string | null;
  cancelled_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockTransferLinesTable {
  id: string;
  stock_transfer_id: string;
  line_number: number;
  product_variant_id: string;
  quantity: string;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  /** JSON array of { lotNumber, quantity } in the line's unit, or null (FEFO). */
  lot_allocations: unknown;
  /** JSON array of { stockLotId, quantity (base), valueMinorUnits } frozen at dispatch. */
  dispatched: unknown;
  dispatched_value_amount: string | null;
  dispatched_value_currency: string | null;
  received_quantity: string | null;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0084 — why stock was adjusted (optional own GL account). */
export interface StockAdjustmentReasonsTable {
  id: string;
  name: string;
  direction: Generated<string>;
  account_id: string | null;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0084 — stock adjustment document (ADJ-). */
export interface StockAdjustmentsTable {
  id: string;
  adjustment_number: string;
  status: Generated<string>;
  warehouse_id: string;
  location_id: string;
  reason_id: string | null;
  adjustment_date: Generated<string>;
  notes: string | null;
  created_by: string | null;
  posted_by: string | null;
  posted_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface StockAdjustmentLinesTable {
  id: string;
  stock_adjustment_id: string;
  line_number: number;
  product_variant_id: string;
  direction: string;
  quantity: string;
  unit_of_measure_id: string | null;
  unit_factor: Generated<string>;
  unit_cost_amount: string | null;
  unit_cost_currency: string | null;
  lot_number: string | null;
  expiry_date: string | null;
  reason_id: string | null;
  posted_value_amount: string | null;
  posted_value_currency: string | null;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0085 — item images (objects in the shared MinIO bucket). */
export interface ProductImagesTable {
  id: string;
  product_id: string;
  product_variant_id: string | null;
  storage_key: string;
  thumbnail_key: string;
  mime_type: string;
  size_bytes: number;
  is_primary: Generated<boolean>;
  sort_order: Generated<number>;
  created_by: string | null;
  created_at: Generated<Date>;
}

/** Migration 0106 — recurring journal entries. */
export interface RecurringJournalEntriesTable {
  id: string;
  name: string;
  description: string | null;
  frequency: string;
  start_date: string;
  next_run_date: string;
  end_date: string | null;
  auto_post: Generated<boolean>;
  is_active: Generated<boolean>;
  lines: unknown;
  last_entry_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0106 — fixed assets register. Amounts in minor units (tenant currency). */
export interface FixedAssetsTable {
  id: string;
  code: string;
  name: string;
  acquisition_date: string;
  depreciation_start: string;
  cost_amount: string;
  salvage_amount: Generated<string>;
  opening_accumulated_amount: Generated<string>;
  useful_life_months: number;
  asset_account_id: string;
  accumulated_account_id: string;
  expense_account_id: string;
  cost_center_id: string | null;
  status: Generated<string>;
  disposed_at: string | null;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0136 — prepaid expense / deferred revenue schedules. Amounts in minor units (tenant currency). */
export interface AmortisationSchedulesTable {
  id: string;
  kind: string;
  name: string;
  total_amount: string;
  start_month: string;
  months: number;
  balance_account_id: string;
  pnl_account_id: string;
  cost_center_id: string | null;
  branch_id: string | null;
  status: Generated<string>;
  notes: string | null;
  activated_at: Date | null;
  cancelled_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AmortisationScheduleLinesTable {
  id: string;
  schedule_id: string;
  line_no: number;
  period_end: string;
  amount: string;
  journal_entry_id: string | null;
  posted_at: Date | null;
  last_error: string | null;
  last_attempt_at: Date | null;
}

export interface FixedAssetDepreciationsTable {
  id: string;
  fixed_asset_id: string;
  period_end: string;
  amount: string;
  journal_entry_id: string | null;
  created_at: Generated<Date>;
}

/** Migration 0106 — budgets (budget vs actual). */
export interface BudgetsTable {
  id: string;
  name: string;
  fiscal_year_id: string;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface BudgetLinesTable {
  id: string;
  budget_id: string;
  account_id: string;
  month: number;
  amount: string;
}

/** Migration 0106 — imported bank statement lines (signed amount: + deposit, − withdrawal). */
export interface BankStatementLinesTable {
  id: string;
  treasury_id: string;
  line_date: string;
  description: string | null;
  reference: string | null;
  amount: string;
  status: Generated<string>;
  matched_line_id: string | null;
  import_batch: string | null;
  created_at: Generated<Date>;
}

/** Migration 0160 — light fleet, part 1: the vehicle file. NUMERIC columns read as strings. */
export interface VehiclesTable {
  id: string;
  code: string;
  plate_number: string;
  vehicle_type: Generated<string>;
  make: string | null;
  model: string | null;
  model_year: number | null;
  color: string | null;
  chassis_number: string | null;
  engine_number: string | null;
  fuel_type: Generated<string>;
  tank_capacity_liters: string | null;
  branch_id: string;
  status: Generated<string>;
  ownership: Generated<string>;
  fixed_asset_id: string | null;
  warehouse_id: string | null;
  cost_center_id: string;
  acquisition_date: string | null;
  odometer: Generated<string>;
  odometer_date: string | null;
  notes: string | null;
  custom_fields: Generated<Record<string, unknown>>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0160: driver history (to_date null = current). */
export interface VehicleDriversTable {
  id: string;
  vehicle_id: string;
  employee_id: string | null;
  driver_name: string;
  from_date: string;
  to_date: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

/** Migration 0160: renewals (renewed_by_id set = superseded). */
export interface VehicleDocumentsTable {
  id: string;
  vehicle_id: string | null;
  employee_id: string | null;
  holder_name: string | null;
  kind: string;
  title: string | null;
  document_number: string | null;
  issuer: string | null;
  start_date: string | null;
  expiry_date: string;
  remind_days: Generated<number>;
  notes: string | null;
  renewed_by_id: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0161: what the renewal cost and how it was paid ('none' | 'treasury' | 'supplier'). */
  cost_minor: Generated<string>;
  currency: Generated<string | null>;
  payment_method: Generated<string>;
  treasury_id: Generated<string | null>;
  supplier_id: Generated<string | null>;
  category_id: Generated<string | null>;
  branch_id: Generated<string | null>;
  paid_date: Generated<string | null>;
  payment_void_date: Generated<string | null>;
  payment_void_reason: Generated<string | null>;
  payment_voided_by: Generated<string | null>;
  payment_voided_at: Generated<Date | null>;
}

/** Migration 0160. */
export interface VehicleOdometerReadingsTable {
  id: string;
  vehicle_id: string;
  reading_date: string;
  reading: string;
  source: Generated<string>;
  source_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

/** Migration 0160. */
export interface VehicleServiceTypesTable {
  id: string;
  name: string;
  interval_km: number | null;
  interval_months: number | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0160. */
export interface VehicleServicePlansTable {
  id: string;
  vehicle_id: string;
  service_type_id: string;
  interval_km: number | null;
  interval_months: number | null;
  remind_km: Generated<number>;
  remind_days: Generated<number>;
  baseline_date: string | null;
  baseline_odometer: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0160 — a maintenance record (MS-). Money columns are minor units (BIGINT as string). */
export interface VehicleServicesTable {
  id: string;
  number: string;
  vehicle_id: string;
  branch_id: string | null;
  service_date: string;
  odometer: string | null;
  vendor_name: string | null;
  supplier_id: string | null;
  currency: string;
  total_minor: Generated<string>;
  status: Generated<string>;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
  /** Migration 0161: how it was paid ('none' | 'treasury' | 'supplier' = on the record's supplier). */
  payment_method: Generated<string>;
  treasury_id: Generated<string | null>;
  category_id: Generated<string | null>;
  void_date: Generated<string | null>;
}

/** Migration 0160. */
export interface VehicleServiceItemsTable {
  id: string;
  service_id: string;
  service_type_id: string | null;
  description: string | null;
  amount_minor: Generated<string>;
}

/** Migration 0161: which treasury expense item each kind of fleet cost uses (one row, id = 1). */
export interface FleetSettingsTable {
  id: Generated<number>;
  fuel_category_id: string | null;
  maintenance_category_id: string | null;
  licence_category_id: string | null;
  /** Migration 0162: the item a rented vehicle's monthly rent uses (default «إيجارات»). */
  rent_category_id: Generated<string | null>;
  updated_at: Generated<Date>;
}

/** Migration 0161 — a fill-up (FL-). payment_method 'treasury' (posted at once) | 'account' (a station's bill). */
export interface VehicleFuelLogsTable {
  id: string;
  number: string;
  vehicle_id: string;
  branch_id: string;
  fuel_date: string;
  liters: string;
  amount_minor: string;
  currency: string;
  odometer: string | null;
  station_name: string | null;
  driver_employee_id: string | null;
  driver_name: string | null;
  payment_method: string;
  treasury_id: string | null;
  supplier_id: string | null;
  category_id: string | null;
  station_bill_id: string | null;
  status: Generated<string>;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  void_date: string | null;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
}

/** Migration 0162 — a rented vehicle's rent contract (VR-). status 'active' | 'paused' | 'ended'. */
export interface VehicleRentContractsTable {
  id: string;
  number: string;
  vehicle_id: string;
  supplier_id: string;
  branch_id: string;
  currency: string;
  start_date: string;
  end_date: string | null;
  monthly_amount_minor: string;
  auto_post: Generated<boolean>;
  status: Generated<string>;
  return_date: string | null;
  lessor_reference: string | null;
  category_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0162 — a rent contract's history. */
export interface VehicleRentContractEventsTable {
  id: string;
  contract_id: string;
  kind: string;
  effective_date: string;
  amount_minor: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

/** Migration 0162 — one month's rent (RT-). status 'draft' | 'posted' | 'voided' | 'skipped'. */
export interface VehicleRentChargesTable {
  id: string;
  number: string;
  contract_id: string;
  vehicle_id: string;
  branch_id: string;
  supplier_id: string;
  due_date: string;
  amount_minor: string;
  currency: string;
  category_id: string | null;
  status: Generated<string>;
  notes: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  posted_by: string | null;
  posted_at: Date | null;
  void_date: string | null;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
  /** Migration 0165 — the voided / skipped month this one was made again for (W8). */
  replaces_charge_id: string | null;
}

/** Migration 0163 — a vehicle trip (TR-). status 'planned' | 'out' | 'returned' | 'cancelled'. */
export interface VehicleTripsTable {
  id: string;
  number: string;
  vehicle_id: string;
  branch_id: string;
  trip_date: string;
  driver_employee_id: string | null;
  driver_name: string;
  helper_employee_id: string | null;
  helper_name: string | null;
  sales_rep_id: string | null;
  route: string | null;
  purpose: string | null;
  status: Generated<string>;
  out_at: Date | null;
  odometer_out: string | null;
  in_at: Date | null;
  odometer_in: string | null;
  cancel_reason: string | null;
  notes: string | null;
  created_by: string | null;
  out_by: string | null;
  in_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0163 — a delivery note on a trip. result 'pending' | 'delivered' | 'returned'. */
export interface VehicleTripDeliveriesTable {
  id: string;
  trip_id: string;
  delivery_id: string;
  sequence: number;
  result: Generated<string>;
  result_note: string | null;
  marked_at: Date | null;
  marked_by: string | null;
  created_at: Generated<Date>;
}

/** Migration 0161 — a station's bill (SB-) grouping its on-account fill-ups. */
export interface FleetStationBillsTable {
  id: string;
  number: string;
  supplier_id: string;
  branch_id: string;
  bill_date: string;
  period_from: string;
  period_to: string;
  supplier_invoice_number: string | null;
  currency: string;
  total_minor: string;
  category_id: string | null;
  fuel_log_ids: string[];
  status: Generated<string>;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  void_date: string | null;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
}

/** Migration 0170 — integration API keys (storefront plan §4.2). Only a SHA-256 of the secret is stored. */
export interface IntegrationApiKeysTable {
  id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes: string[];
  created_by: string | null;
  created_at: Generated<Date>;
  last_used_at: Date | null;
  revoked_at: Date | null;
  revoked_by: string | null;
}

/** Migration 0171 — where order status changes are posted (storefront plan §4.5). */
export interface WebhookSubscriptionsTable {
  id: string;
  url: string;
  secret_encrypted: string;
  /** Empty = every event type. */
  event_types: Generated<string[]>;
  is_active: Generated<boolean>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface WebhookDeliveriesTable {
  id: string;
  subscription_id: string;
  outbox_event_id: string;
  event_type: string;
  payload: unknown;
  status: Generated<string>;
  attempts: Generated<number>;
  next_attempt_at: Generated<Date>;
  locked_until: Date | null;
  last_error: string | null;
  last_status_code: number | null;
  delivered_at: Date | null;
  created_at: Generated<Date>;
}

export interface WebhookDeliveryAttemptsTable {
  id: string;
  delivery_id: string;
  attempted_at: Generated<Date>;
  status_code: number | null;
  error: string | null;
  duration_ms: number;
}

export interface TenantDatabase {
  schema_migrations: SchemaMigrationsTable;
  tenant_settings: TenantSettingsTable;
  branches: BranchesTable;
  numbering_sequences: NumberingSequencesTable;
  document_templates: DocumentTemplatesTable;
  tax_rules: TaxRulesTable;
  custom_field_definitions: CustomFieldDefinitionsTable;
  permissions: PermissionsTable;
  roles: RolesTable;
  role_permissions: RolePermissionsTable;
  users: UsersTable;
  user_branch_access: UserBranchAccessTable;
  user_treasury_access: UserTreasuryAccessTable;
  cheque_events: ChequeEventsTable;
  approval_chains: ApprovalChainsTable;
  audit_logs: AuditLogsTable;
  refresh_tokens: RefreshTokensTable;
  account_action_tokens: AccountActionTokensTable;
  user_backup_codes: UserBackupCodesTable;
  units_of_measure: UnitsOfMeasureTable;
  warehouses: WarehousesTable;
  products: ProductsTable;
  inventory_settings: InventorySettingsTable;
  product_categories: ProductCategoriesTable;
  product_brands: ProductBrandsTable;
  product_barcodes: ProductBarcodesTable;
  product_variants: ProductVariantsTable;
  warehouse_locations: WarehouseLocationsTable;
  stock_levels: StockLevelsTable;
  stock_movements: StockMovementsTable;
  landed_costs: LandedCostsTable;
  landed_cost_allocations: LandedCostAllocationsTable;
  stock_lots: StockLotsTable;
  stock_lot_levels: StockLotLevelsTable;
  stock_lot_consumptions: StockLotConsumptionsTable;
  stock_counts: StockCountsTable;
  product_units: ProductUnitsTable;
  stock_count_lines: StockCountLinesTable;
  stock_transfers: StockTransfersTable;
  stock_transfer_lines: StockTransferLinesTable;
  stock_adjustment_reasons: StockAdjustmentReasonsTable;
  stock_adjustments: StockAdjustmentsTable;
  stock_adjustment_lines: StockAdjustmentLinesTable;
  product_images: ProductImagesTable;
  suppliers: SuppliersTable;
  purchase_requisitions: PurchaseRequisitionsTable;
  purchase_requisition_lines: PurchaseRequisitionLinesTable;
  request_for_quotations: RequestForQuotationsTable;
  rfq_lines: RfqLinesTable;
  rfq_suppliers: RfqSuppliersTable;
  supplier_quotations: SupplierQuotationsTable;
  supplier_quotation_lines: SupplierQuotationLinesTable;
  purchase_orders: PurchaseOrdersTable;
  purchase_order_lines: PurchaseOrderLinesTable;
  goods_receipts: GoodsReceiptsTable;
  goods_receipt_lines: GoodsReceiptLinesTable;
  purchase_returns: PurchaseReturnsTable;
  sales_channels: SalesChannelsTable;
  sales_reps: SalesRepsTable;
  commission_plans: CommissionPlansTable;
  commission_plan_tiers: CommissionPlanTiersTable;
  sales_rep_targets: SalesRepTargetsTable;
  commission_sheets: CommissionSheetsTable;
  commission_sheet_lines: CommissionSheetLinesTable;
  commission_payments: CommissionPaymentsTable;
  hr_departments: HrDepartmentsTable;
  hr_job_titles: HrJobTitlesTable;
  employees: EmployeesTable;
  hr_salary_components: HrSalaryComponentsTable;
  hr_employee_salaries: HrEmployeeSalariesTable;
  hr_employee_salary_lines: HrEmployeeSalaryLinesTable;
  hr_shifts: HrShiftsTable;
  hr_public_holidays: HrPublicHolidaysTable;
  hr_attendance_imports: HrAttendanceImportsTable;
  hr_attendance_punches: HrAttendancePunchesTable;
  hr_attendance_days: HrAttendanceDaysTable;
  hr_leave_types: HrLeaveTypesTable;
  hr_leave_balances: HrLeaveBalancesTable;
  hr_leave_requests: HrLeaveRequestsTable;
  hr_loans: HrLoansTable;
  van_settlements: VanSettlementsTable;
  van_settlement_lines: VanSettlementLinesTable;
  van_settlement_cheques: VanSettlementChequesTable;
  vehicles: VehiclesTable;
  vehicle_drivers: VehicleDriversTable;
  vehicle_documents: VehicleDocumentsTable;
  vehicle_odometer_readings: VehicleOdometerReadingsTable;
  vehicle_service_types: VehicleServiceTypesTable;
  vehicle_service_plans: VehicleServicePlansTable;
  vehicle_services: VehicleServicesTable;
  vehicle_service_items: VehicleServiceItemsTable;
  fleet_settings: FleetSettingsTable;
  vehicle_fuel_logs: VehicleFuelLogsTable;
  fleet_station_bills: FleetStationBillsTable;
  vehicle_rent_contracts: VehicleRentContractsTable;
  vehicle_rent_contract_events: VehicleRentContractEventsTable;
  vehicle_rent_charges: VehicleRentChargesTable;
  vehicle_trips: VehicleTripsTable;
  vehicle_trip_deliveries: VehicleTripDeliveriesTable;
  hr_loan_installments: HrLoanInstallmentsTable;
  hr_loan_repayments: HrLoanRepaymentsTable;
  hr_loan_settlements: HrLoanSettlementsTable;
  hr_pay_adjustments: HrPayAdjustmentsTable;
  hr_payroll_runs: HrPayrollRunsTable;
  hr_payroll_lines: HrPayrollLinesTable;
  hr_payroll_payments: HrPayrollPaymentsTable;
  customer_refunds: CustomerRefundsTable;
  financial_credit_notes: FinancialCreditNotesTable;
  financial_credit_note_lines: FinancialCreditNoteLinesTable;
  financial_credit_note_allocations: FinancialCreditNoteAllocationsTable;
  financial_debit_notes: FinancialDebitNotesTable;
  financial_debit_note_lines: FinancialDebitNoteLinesTable;
  financial_debit_note_allocations: FinancialDebitNoteAllocationsTable;
  pos_held_carts: PosHeldCartsTable;
  pos_approvals: PosApprovalsTable;
  price_list_category_rules: PriceListCategoryRulesTable;
  price_lists: PriceListsTable;
  price_list_items: PriceListItemsTable;
  channel_settlements: ChannelSettlementsTable;
  channel_settlement_lines: ChannelSettlementLinesTable;
  currencies: CurrenciesTable;
  purchase_debit_notes: PurchaseDebitNotesTable;
  purchase_debit_note_lines: PurchaseDebitNoteLinesTable;
  purchase_return_lines: PurchaseReturnLinesTable;
  outbox_events: OutboxEventsTable;
  purchase_invoices: PurchaseInvoicesTable;
  purchase_invoice_lines: PurchaseInvoiceLinesTable;
  customers: CustomersTable;
  eta_credentials: EtaCredentialsTable;
  quotations: QuotationsTable;
  quotation_lines: QuotationLinesTable;
  sales_orders: SalesOrdersTable;
  sales_order_lines: SalesOrderLinesTable;
  deliveries: DeliveriesTable;
  delivery_lines: DeliveryLinesTable;
  sales_invoices: SalesInvoicesTable;
  sales_invoice_lines: SalesInvoiceLinesTable;
  payments_received: PaymentsReceivedTable;
  payment_allocations: PaymentAllocationsTable;
  customer_groups: CustomerGroupsTable;
  sales_invoice_installments: SalesInvoiceInstallmentsTable;
  supplier_payments: SupplierPaymentsTable;
  supplier_payment_allocations: SupplierPaymentAllocationsTable;
  sales_returns: SalesReturnsTable;
  sales_return_lines: SalesReturnLinesTable;
  sales_credit_notes: SalesCreditNotesTable;
  sales_credit_note_lines: SalesCreditNoteLinesTable;
  chart_of_accounts: ChartOfAccountsTable;
  fiscal_years: FiscalYearsTable;
  accounting_periods: AccountingPeriodsTable;
  journal_entries: JournalEntriesTable;
  journal_entry_lines: JournalEntryLinesTable;
  accounting_settings: AccountingSettingsTable;
  cost_centers: CostCentersTable;
  treasuries: TreasuriesTable;
  recurring_journal_entries: RecurringJournalEntriesTable;
  fixed_assets: FixedAssetsTable;
  fixed_asset_depreciations: FixedAssetDepreciationsTable;
  amortisation_schedules: AmortisationSchedulesTable;
  amortisation_schedule_lines: AmortisationScheduleLinesTable;
  budgets: BudgetsTable;
  budget_lines: BudgetLinesTable;
  bank_statement_lines: BankStatementLinesTable;
  treasury_categories: TreasuryCategoriesTable;
  treasury_vouchers: TreasuryVouchersTable;
  pos_sessions: PosSessionsTable;
  tenant_feature_toggles: TenantFeatureTogglesTable;
  app_settings: AppSettingsTable;
  attachments: AttachmentsTable;
  exchange_rates: ExchangeRatesTable;
  integration_api_keys: IntegrationApiKeysTable;
  webhook_subscriptions: WebhookSubscriptionsTable;
  webhook_deliveries: WebhookDeliveriesTable;
  webhook_delivery_attempts: WebhookDeliveryAttemptsTable;
}

const SCHEMA_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Validates a tenant schema name before it's interpolated into a raw SQL
 * connection option or DDL statement. Defense in depth: schema names
 * originate from public.tenants (trusted), but nothing here should ever
 * trust a string blindly before using it in raw SQL.
 */
export function assertValidSchemaName(schemaName: string): void {
  if (!SCHEMA_NAME_PATTERN.test(schemaName)) {
    throw new Error(
      `Invalid tenant schema name "${schemaName}": must be lowercase, start ` +
        `with a letter, and contain only letters, digits, and underscores.`,
    );
  }
}

/**
 * DATE columns come back as the 'YYYY-MM-DD' text Postgres sent, not as a
 * JS Date. node-postgres' default turns a DATE into a Date at LOCAL
 * midnight, which disagreed with every table type above (`string`) and
 * every contract (`z.string()`): reading any document with a date set —
 * a purchase invoice's invoice date, a journal entry's entry date — failed
 * the response schema with a 500, and dates near midnight could shift a
 * day when re-serialised in UTC. Found 2026-10-08 (journal entries list).
 * Only DATE (OID 1082) changes; TIMESTAMPTZ stays a Date.
 */
const TENANT_PG_TYPES: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === types.builtins.DATE ? (value: string) => value : types.getTypeParser(oid, format)) as CustomTypesConfig['getTypeParser'],
};

export function createTenantKyselyClient(
  connectionString: string,
  schemaName: string,
): Kysely<TenantDatabase> {
  assertValidSchemaName(schemaName);

  const pool = new Pool({
    connectionString,
    options: `-c search_path="${schemaName}"`,
    types: TENANT_PG_TYPES,
  });
  // An idle connection that drops (the database restarted, the PC woke from sleep) is emitted as
  // 'error' on the pool; with no listener Node treats it as uncaught and the whole API exits.
  // The pool discards that connection and opens a new one on the next query.
  pool.on('error', (err) => {
    console.warn(`[db] idle connection error (${schemaName}): ${err.message}`);
  });
  return new Kysely<TenantDatabase>({ dialect: new PostgresDialect({ pool }) });
}

export interface ChartOfAccountsTable {
  id: string;
  code: string;
  name: string;
  account_type: string;
  normal_balance: string;
  parent_id: string | null;
  is_group: boolean;
  is_system: boolean;
  /** DB DEFAULT TRUE (migration 0048) — create() intentionally omits it. */
  is_active: Generated<boolean>;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0133: an expense account counted as cost of sales (gross profit); covers its subtree. */
  is_cost_of_sales: Generated<boolean>;
}

export interface FiscalYearsTable {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  /** DB DEFAULT 'open' (migration 0049) — create() intentionally omits it. */
  status: Generated<string>;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AccountingPeriodsTable {
  id: string;
  fiscal_year_id: string;
  name: string;
  start_date: string;
  end_date: string;
  /** DB DEFAULT 'open' (migration 0049) — create() intentionally omits it. */
  status: Generated<string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface JournalEntriesTable {
  id: string;
  entry_number: string;
  entry_date: string;
  currency: string;
  /** DB DEFAULT 'draft' (migration 0050) — create() intentionally omits it. */
  status: Generated<string>;
  source: string;
  description: string | null;
  reversal_of_entry_id: string | null;
  posted_at: Date | null;
  notes: string | null;
  custom_fields: unknown;
  /** Set only on auto-generated entries (source = 'auto') — see migration 0051. */
  source_reference_type: string | null;
  source_reference_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
}

export interface JournalEntryLinesTable {
  id: string;
  journal_entry_id: string;
  account_id: string;
  debit_amount: string;
  credit_amount: string;
  description: string | null;
  line_order: number;
  cost_center_id: string | null;
  /** DB DEFAULT FALSE (migration 0057) — createMany() intentionally omits it. */
  is_reconciled: Generated<boolean>;
  reconciled_at: Date | null;
  created_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0132: the party a manual line on a customers / suppliers / employee account belongs to (at most one). */
  customer_id: Generated<string | null>;
  supplier_id: Generated<string | null>;
  employee_id: Generated<string | null>;
  /** Migration 0132: the treasury a manual line on a treasury's account moves. */
  treasury_id: Generated<string | null>;
}

export interface AccountingSettingsTable {
  id: string;
  singleton: boolean;
  /** Migration 0112 — أوراق قبض / أوراق دفع. */
  notes_receivable_account_id: Generated<string | null>;
  notes_payable_account_id: Generated<string | null>;
  accounts_receivable_account_id: string | null;
  inventory_account_id: string | null;
  cogs_account_id: string | null;
  sales_returns_contra_account_id: string | null;
  revenue_account_id: string | null;
  accounts_payable_account_id: string | null;
  purchase_expense_account_id: string | null;
  /** Migration 0061 — POS feature Stage 1 (claude/sales-pos-research.md). */
  cash_account_id: string | null;
  /** Migration 0061 — POS feature Stage 1. Never auto-populated, same reasoning as purchase_expense_account_id. */
  cash_over_short_account_id: string | null;
  /** Migration 0073 — multi-currency Phase 1 (claude/multi-currency-strategy.md). Never auto-populated, same reasoning as purchase_expense_account_id; unused until Phase 4 wires realized gain/loss posting. */
  exchange_gain_loss_account_id: string | null;
  /** Migration 0084 — inventory value postings. */
  grni_account_id: string | null;
  inventory_adjustment_account_id: string | null;
  opening_balance_equity_account_id: string | null;
  landed_cost_clearing_account_id: string | null;
  /** Migration 0105 — year-end closing posts the year's result here (default 32 أرباح مرحّلة). */
  retained_earnings_account_id: Generated<string | null>;
  /** Migration 0106 — only 'accounting.approve' may post manual entries. */
  require_entry_approval: Generated<boolean>;
  /** Migration 0106 — automatic entries wait as drafts for review. */
  review_auto_entries: Generated<boolean>;
  /** Migration 0089 — non-cash receipts/payments without a chosen bank account. */
  default_bank_account_id: string | null;
  /** Migration 0091 — invoice tax postings. */
  vat_output_account_id: string | null;
  vat_input_account_id: string | null;
  table_tax_output_account_id: string | null;
  table_tax_input_account_id: string | null;
  withholding_payable_account_id: string | null;
  withholding_receivable_account_id: string | null;
  /** Migration 0127 — HR: employee advances (117), salaries expense (521), salaries payable (214). */
  employee_advances_account_id: Generated<string | null>;
  salaries_expense_account_id: Generated<string | null>;
  salaries_payable_account_id: Generated<string | null>;
  /** Migration 0135 — post sales revenue before discounts; discounts to sales_discount_account_id. */
  show_discounts_gross: Generated<boolean>;
  sales_discount_account_id: Generated<string | null>;
  /** Migration 0143 — financial debit notes credit purchase allowances here («خصم مكتسب»). */
  purchase_allowances_account_id: Generated<string | null>;
  /** Migration 0157 — reps' commissions: expense (5295) and payable (2111). */
  commission_expense_account_id: Generated<string | null>;
  commissions_payable_account_id: Generated<string | null>;
  /** Migration 0159: other income (44) — a van stock shortage charged above cost. */
  other_income_account_id: Generated<string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/**
 * exchange_rates (migration 0072 — multi-currency Phase 1, see
 * claude/multi-currency-strategy.md). Append-only quote ledger — see
 * that migration's comment for why there's no update/delete.
 */
export interface ExchangeRatesTable {
  id: string;
  from_currency: string;
  to_currency: string;
  rate: string;
  rate_date: string;
  source: string;
  created_at: Generated<Date>;
}

export interface PosSessionsTable {
  id: string;
  cashier_user_id: string;
  status: string;
  opening_cash_amount: string;
  currency: string;
  /** Migration 0064 — POS feature Stage 3. Resolved once per session, at open time (see that migration's comment). */
  warehouse_id: string | null;
  expected_cash_amount: string | null;
  counted_cash_amount: string | null;
  variance_amount: string | null;
  notes: string | null;
  opened_at: Generated<Date>;
  closed_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0095 — the cash box the session's cash goes into. */
  treasury_id: string | null;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
}

export interface CostCentersTable {
  id: string;
  code: string;
  name: string;
  /** DB DEFAULT TRUE (migration 0055) — create() intentionally omits it. */
  is_active: Generated<boolean>;
  notes: string | null;
  custom_fields: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0095: the former bank_accounts — every place money sits (cash box, bank, e-wallet). */
export interface TreasuriesTable {
  id: string;
  code: string;
  name: string;
  kind: Generated<string>;
  bank_name: string | null;
  account_number: string | null;
  iban: string | null;
  currency: string;
  /** Optional link to the chart of accounts (Accounting on); null → cash / default bank mapping. */
  chart_of_account_id: string | null;
  opening_balance_amount: Generated<string>;
  opening_balance_date: string | null;
  /** DB DEFAULT TRUE (migration 0058) — create() intentionally omits it. */
  is_active: Generated<boolean>;
  is_default: Generated<boolean>;
  notes: string | null;
  custom_fields: Generated<unknown>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130. */
  branch_id: string;
  /** Migration 0138: custody (عهدة) — the employee holding it, and its controls. */
  employee_id: Generated<string | null>;
  custody_limit_amount: Generated<string | null>;
  settlement_days: Generated<number | null>;
  allow_top_up: Generated<boolean>;
  cost_center_id: Generated<string | null>;
}

export interface TreasuryCategoriesTable {
  id: string;
  kind: string;
  name: string;
  chart_of_account_id: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface TreasuryVouchersTable {
  id: string;
  voucher_number: string;
  kind: string;
  status: Generated<string>;
  voucher_date: string;
  treasury_id: string;
  to_treasury_id: string | null;
  category_id: string | null;
  amount: string;
  currency: string;
  counterparty: string | null;
  description: string | null;
  reference: string | null;
  created_by_user_id: string | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  /** Migration 0113 — cash put into / taken out of a POS drawer during that shift. */
  pos_session_id: Generated<string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
  /** Migration 0138: cost centre of an expense / income. */
  cost_center_id: Generated<string | null>;
}


/** Migration 0069 — Layer 2 of claude/platform-flexibility-strategy.md
 * (tenant self-service module toggles, on top of Layer 1's Plan/
 * PlanFeature ceiling in the public schema). No row for a key means
 * "enabled" — see that migration's own comment. */
/** Migration 0119 — the settings hub's store: a row per option someone changed (APP_SETTINGS). */
export interface AppSettingsTable {
  key: string;
  value: unknown;
  updated_at: Generated<Date>;
  updated_by: string | null;
}

export interface TenantFeatureTogglesTable {
  feature_key: string;
  enabled: boolean;
  updated_at: Generated<Date>;
}

/** Migration 0113 — money paid back to a customer (رد مبلغ لعميل). */
/** Migration 0142 — financial credit note (إشعار دائن مالي): credit with no goods returned. */
export interface FinancialCreditNotesTable {
  id: string;
  note_number: string;
  customer_id: string;
  branch_id: string | null;
  status: Generated<string>;
  note_date: string;
  reason: string;
  sales_invoice_id: string | null;
  currency: string;
  prices_include_tax: Generated<boolean>;
  net_amount: Generated<string>;
  vat_amount: Generated<string>;
  table_tax_amount: Generated<string>;
  withholding_amount: Generated<string>;
  total_amount: Generated<string>;
  reference: string | null;
  notes: string | null;
  custom_fields: Generated<unknown>;
  created_by_user_id: string | null;
  posted_at: Date | null;
  void_date: string | null;
  void_reason: string | null;
  voided_at: Date | null;
  voided_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface FinancialCreditNoteLinesTable {
  id: string;
  financial_credit_note_id: string;
  line_order: number;
  description: string;
  product_variant_id: string | null;
  cost_center_id: string | null;
  amount: string;
  net_amount: string;
  taxes: Generated<unknown>;
  created_at: Generated<Date>;
}

export interface FinancialCreditNoteAllocationsTable {
  id: string;
  financial_credit_note_id: string;
  sales_invoice_id: string;
  amount: string;
  created_at: Generated<Date>;
}

/** Migration 0143 — financial debit note (إشعار مدين مالي): supplier credit with no goods returned. */
export interface FinancialDebitNotesTable {
  id: string;
  note_number: string;
  supplier_id: string;
  branch_id: string | null;
  status: Generated<string>;
  note_date: string;
  reason: string;
  purchase_invoice_id: string | null;
  currency: string;
  prices_include_tax: Generated<boolean>;
  net_amount: Generated<string>;
  vat_amount: Generated<string>;
  table_tax_amount: Generated<string>;
  withholding_amount: Generated<string>;
  total_amount: Generated<string>;
  reference: string | null;
  notes: string | null;
  custom_fields: Generated<unknown>;
  created_by_user_id: string | null;
  posted_at: Date | null;
  void_date: string | null;
  void_reason: string | null;
  voided_at: Date | null;
  voided_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface FinancialDebitNoteLinesTable {
  id: string;
  financial_debit_note_id: string;
  line_order: number;
  description: string;
  product_variant_id: string | null;
  cost_center_id: string | null;
  amount: string;
  net_amount: string;
  taxes: Generated<unknown>;
  created_at: Generated<Date>;
}

export interface FinancialDebitNoteAllocationsTable {
  id: string;
  financial_debit_note_id: string;
  purchase_invoice_id: string;
  amount: string;
  created_at: Generated<Date>;
}

export interface CustomerRefundsTable {
  id: string;
  refund_number: string;
  customer_id: string;
  status: Generated<string>;
  refund_date: string;
  payment_method: string;
  treasury_id: string | null;
  amount: string;
  currency: string;
  sales_credit_note_id: string | null;
  pos_session_id: string | null;
  approved_by_user_id: string | null;
  created_by_user_id: string | null;
  reference: string | null;
  notes: string | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** Migration 0130: the branch it belongs to (nullable for old code paths; services fill it). */
  branch_id: string | null;
}

/** Migration 0113 — a sale parked at the till. */
export interface PosHeldCartsTable {
  id: string;
  warehouse_id: string;
  pos_session_id: string | null;
  created_by_user_id: string | null;
  label: string | null;
  customer_id: string | null;
  payload: unknown;
  total_amount: Generated<string>;
  currency: string;
  item_count: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Migration 0113 — a supervisor's approval on a till. */
export interface PosApprovalsTable {
  id: Generated<string>;
  pos_session_id: string | null;
  action: string;
  cashier_user_id: string | null;
  approver_user_id: string;
  reference_id: string | null;
  details: Generated<unknown>;
  created_at: Generated<Date>;
}
