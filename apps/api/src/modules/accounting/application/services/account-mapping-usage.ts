import type { Kysely } from 'kysely';
import type { AccountingSettingsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors';

/**
 * Every default-account mapping of accounting_settings, with the Arabic label the Accounting ›
 * Settings screen shows for it — used to say WHERE an account is used when it cannot be
 * deactivated or deleted, and by AccountingSettingsService to name a mapping that points at an
 * account that cannot receive postings.
 */
export const ACCOUNTING_SETTINGS_MAPPINGS = {
  accounts_receivable_account_id: 'حساب العملاء (مدينون)',
  inventory_account_id: 'حساب المخزون',
  cogs_account_id: 'حساب تكلفة البضاعة المباعة',
  sales_returns_contra_account_id: 'حساب مرتجعات المبيعات',
  revenue_account_id: 'حساب إيرادات المبيعات',
  accounts_payable_account_id: 'حساب الموردين (دائنون)',
  purchase_expense_account_id: 'حساب مصروفات المشتريات',
  cash_account_id: 'حساب النقدية',
  cash_over_short_account_id: 'عجز وزيادة النقدية',
  exchange_gain_loss_account_id: 'أرباح وخسائر فروق العملة',
  grni_account_id: 'بضاعة مستلمة لم تصل فواتيرها',
  inventory_adjustment_account_id: 'تسويات وفروق المخزون',
  opening_balance_equity_account_id: 'الأرصدة الافتتاحية',
  landed_cost_clearing_account_id: 'المصاريف الإضافية على المشتريات',
  retained_earnings_account_id: 'الأرباح المرحّلة',
  notes_receivable_account_id: 'أوراق القبض',
  notes_payable_account_id: 'أوراق الدفع',
  default_bank_account_id: 'حساب البنوك الافتراضي',
  vat_output_account_id: 'ضريبة القيمة المضافة - مخرجات',
  vat_input_account_id: 'ضريبة القيمة المضافة - مدخلات',
  table_tax_output_account_id: 'ضريبة الجدول على المبيعات',
  table_tax_input_account_id: 'ضريبة الجدول على المشتريات',
  withholding_payable_account_id: 'خصم من المنبع مستحق علينا',
  withholding_receivable_account_id: 'خصم من المنبع لنا لدى العملاء',
  employee_advances_account_id: 'عهد وسلف الموظفين',
  salaries_expense_account_id: 'مصروف الرواتب والأجور',
  salaries_payable_account_id: 'رواتب مستحقة',
  sales_discount_account_id: 'خصم مسموح به',
  purchase_allowances_account_id: 'مسموحات وخصومات المشتريات',
  commission_expense_account_id: 'عمولات مندوبي المبيعات',
  commissions_payable_account_id: 'عمولات مستحقة للمندوبين',
  other_income_account_id: 'إيرادات أخرى',
} as const satisfies Partial<Record<keyof AccountingSettingsTable, string>>;

export type AccountingSettingsMappingColumn = keyof typeof ACCOUNTING_SETTINGS_MAPPINGS;

const MAPPING_COLUMNS = Object.keys(ACCOUNTING_SETTINGS_MAPPINGS) as AccountingSettingsMappingColumn[];

/** Max places named in the error, so a heavily used account still gives a readable message. */
const MAX_LISTED = 3;

export interface AccountMappingUsage {
  /** Arabic, e.g. `إعدادات المحاسبة: حساب النقدية` or `خزينة: الخزينة الرئيسية`. */
  label: string;
}

/**
 * Where an account is used as a mapping — the places an automatic journal entry looks it up:
 * the accounting settings mappings, treasuries (their linked account), expense / income items,
 * stock adjustment reasons, product categories, purchase invoice lines and fixed assets.
 *
 * mode 'deactivate' looks only at records still in use (active treasuries, items, reasons; assets
 * not disposed): deactivating an account an inactive record points at breaks nothing that can
 * still post. mode 'delete' looks at every record — most of these FKs are ON DELETE SET NULL, so a
 * delete would silently wipe the mapping (and a fixed asset's FK would just refuse it).
 */
export async function findAccountMappingUsages(
  db: Kysely<TenantDatabase>,
  accountId: string,
  mode: 'deactivate' | 'delete',
): Promise<AccountMappingUsage[]> {
  const activeOnly = mode === 'deactivate';
  const usages: AccountMappingUsage[] = [];

  const settings = await db.selectFrom('accounting_settings').select(MAPPING_COLUMNS).executeTakeFirst();
  if (settings) {
    for (const column of MAPPING_COLUMNS) {
      if (settings[column] === accountId) usages.push({ label: `إعدادات المحاسبة: ${ACCOUNTING_SETTINGS_MAPPINGS[column]}` });
    }
  }

  let treasuries = db.selectFrom('treasuries').select('name').where('chart_of_account_id', '=', accountId);
  if (activeOnly) treasuries = treasuries.where('is_active', '=', true);
  for (const row of await treasuries.orderBy('name').execute()) usages.push({ label: `خزينة: ${row.name}` });

  let categories = db.selectFrom('treasury_categories').select('name').where('chart_of_account_id', '=', accountId);
  if (activeOnly) categories = categories.where('is_active', '=', true);
  for (const row of await categories.orderBy('name').execute()) usages.push({ label: `بند مصروفات/إيرادات: ${row.name}` });

  let reasons = db.selectFrom('stock_adjustment_reasons').select('name').where('account_id', '=', accountId);
  if (activeOnly) reasons = reasons.where('is_active', '=', true);
  for (const row of await reasons.orderBy('name').execute()) usages.push({ label: `سبب تسوية مخزون: ${row.name}` });

  let productCategories = db
    .selectFrom('product_categories')
    .select('name')
    .where((eb) =>
      eb.or([
        eb('revenue_account_id', '=', accountId),
        eb('cogs_account_id', '=', accountId),
        eb('inventory_account_id', '=', accountId),
        eb('purchase_expense_account_id', '=', accountId),
      ]),
    );
  if (activeOnly) productCategories = productCategories.where('is_active', '=', true);
  for (const row of await productCategories.orderBy('name').execute()) usages.push({ label: `تصنيف أصناف: ${row.name}` });

  // A purchase invoice line's own expense account (migration 0168): posting a draft looks it up, and a debit note
  // reverses a posted line to it — so a delete looks at every invoice, a deactivation only at drafts.
  let invoiceLines = db
    .selectFrom('purchase_invoice_lines as l')
    .innerJoin('purchase_invoices as i', 'i.id', 'l.purchase_invoice_id')
    .select('i.invoice_number')
    .distinct()
    .where('l.expense_account_id', '=', accountId);
  if (activeOnly) invoiceLines = invoiceLines.where('i.status', '=', 'draft');
  for (const row of await invoiceLines.orderBy('i.invoice_number').execute()) {
    usages.push({ label: `فاتورة شراء: ${row.invoice_number}` });
  }

  let customerGroups = db.selectFrom('customer_groups').select('name').where('receivable_account_id', '=', accountId);
  if (activeOnly) customerGroups = customerGroups.where('is_active', '=', true);
  for (const row of await customerGroups.orderBy('name').execute()) usages.push({ label: `مجموعة عملاء: ${row.name}` });

  let assets = db
    .selectFrom('fixed_assets')
    .select(['code', 'name'])
    .where((eb) =>
      eb.or([eb('asset_account_id', '=', accountId), eb('accumulated_account_id', '=', accountId), eb('expense_account_id', '=', accountId)]),
    );
  if (activeOnly) assets = assets.where('status', '!=', 'disposed');
  for (const row of await assets.orderBy('code').execute()) usages.push({ label: `أصل ثابت: ${row.code} — ${row.name}` });

  return usages;
}

/** The single "where is it used" text of CHART_OF_ACCOUNT.IN_USE_BY_MAPPING ({usage}). */
export function describeUsages(usages: AccountMappingUsage[]): string {
  const listed = usages.slice(0, MAX_LISTED).map((u) => u.label);
  const rest = usages.length - listed.length;
  return rest > 0 ? `${listed.join('، ')} و${rest} غيرهم` : listed.join('، ');
}

/**
 * Refuses deactivating / deleting an account an automatic entry still looks up. Before this guard
 * (pre-go-live audit 2026-11-20) the account was switched off (or the mapping silently nulled) and
 * the next invoice / voucher / depreciation run failed in the background with "inactive account"
 * or "mapping missing" — nowhere near the person who caused it.
 */
export async function assertAccountNotMapped(
  db: Kysely<TenantDatabase>,
  account: { id: string; code: string; name: string },
  mode: 'deactivate' | 'delete',
): Promise<void> {
  const usages = await findAccountMappingUsages(db, account.id, mode);
  if (usages.length === 0) return;
  const usage = describeUsages(usages);
  throw new BusinessRuleError(
    `"${account.code} — ${account.name}" is used by ${usages.length} mapping(s) and cannot be ${mode === 'delete' ? 'deleted' : 'deactivated'}.`,
    {
      code: 'CHART_OF_ACCOUNT.IN_USE_BY_MAPPING',
      params: { code: account.code, name: account.name, usage, count: usages.length },
    },
  );
}
