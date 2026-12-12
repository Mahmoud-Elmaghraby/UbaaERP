import { ConflictError, NotFoundError } from './domain-errors';

/**
 * Centralizes the two error shapes that repeat, nearly verbatim, at 150+
 * call sites across every module: "an entity with this id doesn't exist"
 * and "an entity with this unique field already exists". Both still get a
 * real, stable `code` (looked up in error-messages.ar.ts) and keep an
 * English `message` for logs — call sites just stop hand-writing both.
 *
 * A BusinessRuleError is NOT covered here: those are one-off business
 * rules and each gets its own explicit `code` where it is thrown.
 *
 * Adding a new entity: add one line to ENTITY_LABELS, then a
 * '<ENTITY>.NOT_FOUND' (and '<ENTITY>.DUPLICATE_<FIELD>' if needed) line
 * to error-messages.ar.ts. Never rename an existing key — a `code` is
 * part of the API contract once shipped (see domain-errors.ts).
 */
export const ENTITY_LABELS = {
  BRANCH: 'Branch',
  WAREHOUSE: 'Warehouse',
  WAREHOUSE_LOCATION: 'Warehouse location',
  PRODUCT: 'Product',
  PRODUCT_VARIANT: 'Product variant',
  PRODUCT_CATEGORY: 'Product category',
  PRODUCT_BRAND: 'Brand',
  UNIT_OF_MEASURE: 'Unit of measure',
  STOCK_LEVEL: 'Stock level',
  STOCK_MOVEMENT: 'Stock movement',
  LANDED_COST: 'Landed cost',
  STOCK_COUNT: 'Stock count',
  STOCK_COUNT_LINE: 'Stock count line',
  STOCK_TRANSFER: 'Stock transfer',
  STOCK_TRANSFER_LINE: 'Stock transfer line',
  VAN_SETTLEMENT: 'Van settlement',
  VAN_SETTLEMENT_LINE: 'Van settlement line',
  STOCK_ADJUSTMENT: 'Stock adjustment',
  STOCK_ADJUSTMENT_REASON: 'Stock adjustment reason',
  PRODUCT_IMAGE: 'Product image',
  FISCAL_YEAR: 'Fiscal year',
  CHART_OF_ACCOUNT: 'Chart of accounts entry',
  BANK_ACCOUNT: 'Bank account',
  CURRENCY: 'Currency',
  SALES_CHANNEL: 'Sales channel',
  PRICE_LIST: 'Price list',
  SALES_REP: 'Sales representative',
  COMMISSION_PLAN: 'Commission plan',
  COMMISSION_SHEET: 'Commission sheet',
  COMMISSION_SHEET_LINE: 'Commission sheet line',
  COMMISSION_PAYMENT: 'Commission payment',
  CUSTOMER_GROUP: 'Customer group',
  CHANNEL_SETTLEMENT: 'Channel settlement',
  TREASURY: 'Treasury',
  TREASURY_CATEGORY: 'Treasury item',
  TREASURY_VOUCHER: 'Treasury voucher',
  JOURNAL_ENTRY: 'Journal entry',
  JOURNAL_ENTRY_LINE: 'Journal entry line',
  COST_CENTER: 'Cost center',
  EXCHANGE_RATE: 'Exchange rate',
  ACCOUNTING_PERIOD: 'Accounting period',
  PURCHASE_REQUISITION: 'Purchase requisition',
  PURCHASE_ORDER: 'Purchase order',
  PURCHASE_INVOICE: 'Purchase invoice',
  SUPPLIER_QUOTATION: 'Supplier quotation',
  RFQ: 'RFQ',
  SUPPLIER: 'Supplier',
  GOODS_RECEIPT: 'Goods receipt',
  PURCHASE_RETURN: 'Purchase return',
  SALES_ORDER: 'Sales order',
  SALES_INVOICE: 'Sales invoice',
  SALES_RETURN: 'Sales return',
  SALES_CREDIT_NOTE: 'Sales credit note',
  QUOTATION: 'Quotation',
  CUSTOMER: 'Customer',
  DELIVERY: 'Delivery',
  PAYMENT: 'Payment',
  SUPPLIER_PAYMENT: 'Supplier payment',
  POS_SESSION: 'POS session',
  CUSTOM_FIELD_DEFINITION: 'Custom field definition',
  NUMBERING_SEQUENCE: 'Numbering sequence',
  DOCUMENT_TEMPLATE: 'Document template',
  TAX_RULE: 'Tax rule',
  USER: 'User',
  ROLE: 'Role',
  ATTACHMENT: 'Attachment',
  RECURRING_ENTRY: 'Recurring entry',
  FIXED_ASSET: 'Fixed asset',
  AMORTISATION_SCHEDULE: 'Amortisation schedule',
  BUDGET: 'Budget',
  BANK_STATEMENT_LINE: 'Bank statement line',
  CUSTOMER_REFUND: 'Customer refund',
  FINANCIAL_CREDIT_NOTE: 'Financial credit note',
  FINANCIAL_DEBIT_NOTE: 'Financial debit note',
  POS_HELD_CART: 'Parked sale',
  EMPLOYEE: 'Employee',
  VEHICLE: 'Vehicle',
  VEHICLE_DOCUMENT: 'Vehicle document',
  VEHICLE_ODOMETER_READING: 'Odometer reading',
  VEHICLE_SERVICE_TYPE: 'Maintenance type',
  VEHICLE_SERVICE_PLAN: 'Maintenance plan',
  VEHICLE_SERVICE: 'Maintenance record',
  VEHICLE_FUEL_LOG: 'Fill-up',
  FLEET_STATION_BILL: 'Station bill',
  VEHICLE_RENT_CONTRACT: 'Rent contract',
  VEHICLE_RENT_CHARGE: 'Rent month',
  VEHICLE_TRIP: 'Trip',
  HR_DEPARTMENT: 'Department',
  HR_JOB_TITLE: 'Job title',
  HR_SALARY_COMPONENT: 'Salary component',
  HR_EMPLOYEE_SALARY: 'Salary revision',
  HR_SHIFT: 'Shift',
  HR_HOLIDAY: 'Public holiday',
  HR_ATTENDANCE_DAY: 'Attendance day',
  HR_LEAVE_TYPE: 'Leave type',
  HR_LEAVE_REQUEST: 'Leave request',
  HR_LOAN: 'Employee loan',
  HR_PAY_ADJUSTMENT: 'Bonus or penalty',
  HR_PAYROLL_RUN: 'Payroll run',
  HR_PAYROLL_LINE: 'Payroll line',
  HR_LOAN_REPAYMENT: 'Loan repayment',
  HR_PAYROLL_PAYMENT: 'Salary payment',
  WEBHOOK_SUBSCRIPTION: 'Webhook subscription',
  WEBHOOK_DELIVERY: 'Webhook delivery',
} as const;

export type EntityKey = keyof typeof ENTITY_LABELS;

/**
 * Note: this deliberately flattens minor English-wording variants that
 * existed before (e.g. "Parent account "x" not found." and "Chart of
 * accounts entry "x" not found." both become the CHART_OF_ACCOUNT
 * message) — `message` is now log-only, and the single Arabic message per
 * entity already reads correctly for both cases.
 */
/**
 * `id` accepts `undefined`/`null` for the same reason `duplicateEntity`'s
 * `value` does below: a caller is often referencing an *optional* input
 * field (e.g. an UpdateXInput's foreign key) even though a real
 * not-found here always means something was actually provided. Harmless
 * either way — NOT_FOUND messages never interpolate the id (see file
 * header): a missing id just becomes an empty `""` in the log-only
 * English `message`.
 */
export function entityNotFound(entity: EntityKey, id: string | null | undefined): NotFoundError {
  const shown = id ?? '';
  return new NotFoundError(`${ENTITY_LABELS[entity]} "${shown}" not found.`, {
    code: `${entity}.NOT_FOUND`,
    params: { id: shown },
  });
}

/**
 * `field` becomes part of the `code` (e.g. BRANCH.DUPLICATE_CODE) — add
 * the matching AR_MESSAGES entry when introducing a new (entity, field)
 * pair. For a conflict that isn't a simple single-field duplicate (a
 * composite key, or bespoke business wording), throw a ConflictError with
 * an explicit code directly instead of forcing it through this helper.
 *
 * `value` accepts `undefined` because an *update* input's field is
 * typically optional (a partial patch) even though a real unique-violation
 * here always means it was actually provided — same as the pre-i18n code,
 * which just interpolated the value into a template string either way.
 */
export function duplicateEntity(
  entity: EntityKey,
  field: string,
  value: string | number | undefined,
): ConflictError {
  const shown = value ?? '';
  return new ConflictError(
    `A ${ENTITY_LABELS[entity].toLowerCase()} with ${field} "${shown}" already exists.`,
    { code: `${entity}.DUPLICATE_${field.toUpperCase()}`, params: { value: shown } },
  );
}

/**
 * A guarded status change found the document no longer in the status it was
 * read in — someone else posted / cancelled / confirmed it a moment earlier.
 */
export function statusChanged(entity: EntityKey, id: string): ConflictError {
  return new ConflictError(`${ENTITY_LABELS[entity]} "${id}" changed status concurrently.`, {
    code: 'DOCUMENT.STATUS_CHANGED',
    params: { id },
  });
}
