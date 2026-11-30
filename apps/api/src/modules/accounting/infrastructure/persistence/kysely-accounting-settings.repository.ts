import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { TenantDatabase, AccountingSettingsTable } from '../../../../database/tenant/kysely-client';
import type { AccountingSettingsRepository } from '../../application/ports/accounting-settings.repository';
import type { AccountingSettings, UpdateAccountingSettingsInput } from '../../domain/accounting-settings.entity';
import { isPostgresUniqueViolation } from '../../../../shared/errors/domain-errors';

function toDomain(row: Selectable<AccountingSettingsTable>): AccountingSettings {
  return {
    id: row.id,
    accountsReceivableAccountId: row.accounts_receivable_account_id,
    inventoryAccountId: row.inventory_account_id,
    cogsAccountId: row.cogs_account_id,
    salesReturnsContraAccountId: row.sales_returns_contra_account_id,
    revenueAccountId: row.revenue_account_id,
    accountsPayableAccountId: row.accounts_payable_account_id,
    purchaseExpenseAccountId: row.purchase_expense_account_id,
    cashAccountId: row.cash_account_id,
    cashOverShortAccountId: row.cash_over_short_account_id,
    exchangeGainLossAccountId: row.exchange_gain_loss_account_id,
    grniAccountId: row.grni_account_id,
    inventoryAdjustmentAccountId: row.inventory_adjustment_account_id,
    openingBalanceEquityAccountId: row.opening_balance_equity_account_id,
    landedCostClearingAccountId: row.landed_cost_clearing_account_id,
    retainedEarningsAccountId: row.retained_earnings_account_id ?? null,
    notesReceivableAccountId: row.notes_receivable_account_id ?? null,
    notesPayableAccountId: row.notes_payable_account_id ?? null,
    requireEntryApproval: row.require_entry_approval ?? false,
    reviewAutoEntries: row.review_auto_entries ?? false,
    defaultBankAccountId: row.default_bank_account_id,
    vatOutputAccountId: row.vat_output_account_id,
    vatInputAccountId: row.vat_input_account_id,
    tableTaxOutputAccountId: row.table_tax_output_account_id,
    tableTaxInputAccountId: row.table_tax_input_account_id,
    withholdingPayableAccountId: row.withholding_payable_account_id,
    withholdingReceivableAccountId: row.withholding_receivable_account_id,
    employeeAdvancesAccountId: row.employee_advances_account_id ?? null,
    salariesExpenseAccountId: row.salaries_expense_account_id ?? null,
    salariesPayableAccountId: row.salaries_payable_account_id ?? null,
    showDiscountsGross: row.show_discounts_gross ?? false,
    salesDiscountAccountId: row.sales_discount_account_id ?? null,
    purchaseAllowancesAccountId: row.purchase_allowances_account_id ?? null,
    commissionExpenseAccountId: row.commission_expense_account_id ?? null,
    commissionsPayableAccountId: row.commissions_payable_account_id ?? null,
    otherIncomeAccountId: row.other_income_account_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The default template's own codes for each purpose (migration 0048) —
 * see migration 0052's own comment. 55/56/57 are the dedicated accounts
 * migration 0088 adds (purchase expense, cash over/short, FX differences);
 * 112 البنوك is the default for non-cash receipts (migration 0089).
 */
const DEFAULT_CODES = {
  accounts_receivable_account_id: '113',
  inventory_account_id: '114',
  cogs_account_id: '51',
  sales_returns_contra_account_id: '42',
  revenue_account_id: '41',
  accounts_payable_account_id: '211',
  cash_account_id: '111',
  grni_account_id: '217',
  inventory_adjustment_account_id: '54',
  opening_balance_equity_account_id: '35',
  purchase_expense_account_id: '55',
  cash_over_short_account_id: '56',
  exchange_gain_loss_account_id: '57',
  default_bank_account_id: '112',
  vat_output_account_id: '212',
  vat_input_account_id: '116',
  table_tax_output_account_id: '218',
  table_tax_input_account_id: '55',
  withholding_payable_account_id: '219',
  withholding_receivable_account_id: '118',
  retained_earnings_account_id: '32',
  notes_receivable_account_id: '119',
  notes_payable_account_id: '2110',
  employee_advances_account_id: '117',
  salaries_expense_account_id: '521',
  salaries_payable_account_id: '214',
  // «خصم مكتسب» — financial debit notes (0143) and supplier early-payment discounts (0151).
  purchase_allowances_account_id: '53',
  // Migration 0157: reps' commissions.
  commission_expense_account_id: '5295',
  commissions_payable_account_id: '2111',
  // Migration 0159: a van stock shortage charged above cost.
  other_income_account_id: '44',
} as const;

export class KyselyAccountingSettingsRepository implements AccountingSettingsRepository {
  async getOrCreate(db: Kysely<TenantDatabase>): Promise<AccountingSettings> {
    const existing = await db.selectFrom('accounting_settings').selectAll().executeTakeFirst();
    if (existing) return toDomain(existing);

    // Resolve each purpose's known default code to whatever account currently
    // has that code — NULL if the tenant already renamed/deleted it (see
    // migration 0052's comment: a mapping is allowed to go stale).
    const codes = Object.values(DEFAULT_CODES);
    const rows = await db
      .selectFrom('chart_of_accounts')
      .select(['id', 'code'])
      .where('code', 'in', codes)
      .execute();
    const accountIdByCode = new Map(rows.map((row) => [row.code, row.id]));

    try {
      const created = await db
        .insertInto('accounting_settings')
        .values({
          id: randomUUID(),
          singleton: true,
          accounts_receivable_account_id: accountIdByCode.get(DEFAULT_CODES.accounts_receivable_account_id) ?? null,
          inventory_account_id: accountIdByCode.get(DEFAULT_CODES.inventory_account_id) ?? null,
          cogs_account_id: accountIdByCode.get(DEFAULT_CODES.cogs_account_id) ?? null,
          sales_returns_contra_account_id: accountIdByCode.get(DEFAULT_CODES.sales_returns_contra_account_id) ?? null,
          revenue_account_id: accountIdByCode.get(DEFAULT_CODES.revenue_account_id) ?? null,
          accounts_payable_account_id: accountIdByCode.get(DEFAULT_CODES.accounts_payable_account_id) ?? null,
          purchase_expense_account_id: accountIdByCode.get(DEFAULT_CODES.purchase_expense_account_id) ?? null,
          cash_account_id: accountIdByCode.get(DEFAULT_CODES.cash_account_id) ?? null,
          cash_over_short_account_id: accountIdByCode.get(DEFAULT_CODES.cash_over_short_account_id) ?? null,
          exchange_gain_loss_account_id: accountIdByCode.get(DEFAULT_CODES.exchange_gain_loss_account_id) ?? null,
          grni_account_id: accountIdByCode.get(DEFAULT_CODES.grni_account_id) ?? null,
          inventory_adjustment_account_id: accountIdByCode.get(DEFAULT_CODES.inventory_adjustment_account_id) ?? null,
          opening_balance_equity_account_id: accountIdByCode.get(DEFAULT_CODES.opening_balance_equity_account_id) ?? null,
          landed_cost_clearing_account_id: null,
          retained_earnings_account_id: accountIdByCode.get(DEFAULT_CODES.retained_earnings_account_id) ?? null,
          notes_receivable_account_id: accountIdByCode.get(DEFAULT_CODES.notes_receivable_account_id) ?? null,
          notes_payable_account_id: accountIdByCode.get(DEFAULT_CODES.notes_payable_account_id) ?? null,
          purchase_allowances_account_id: accountIdByCode.get(DEFAULT_CODES.purchase_allowances_account_id) ?? null,
          commission_expense_account_id: accountIdByCode.get(DEFAULT_CODES.commission_expense_account_id) ?? null,
          commissions_payable_account_id: accountIdByCode.get(DEFAULT_CODES.commissions_payable_account_id) ?? null,
          other_income_account_id: accountIdByCode.get(DEFAULT_CODES.other_income_account_id) ?? null,
          default_bank_account_id: accountIdByCode.get(DEFAULT_CODES.default_bank_account_id) ?? null,
          vat_output_account_id: accountIdByCode.get(DEFAULT_CODES.vat_output_account_id) ?? null,
          vat_input_account_id: accountIdByCode.get(DEFAULT_CODES.vat_input_account_id) ?? null,
          table_tax_output_account_id: accountIdByCode.get(DEFAULT_CODES.table_tax_output_account_id) ?? null,
          table_tax_input_account_id: accountIdByCode.get(DEFAULT_CODES.table_tax_input_account_id) ?? null,
          withholding_payable_account_id: accountIdByCode.get(DEFAULT_CODES.withholding_payable_account_id) ?? null,
          withholding_receivable_account_id: accountIdByCode.get(DEFAULT_CODES.withholding_receivable_account_id) ?? null,
          employee_advances_account_id: accountIdByCode.get(DEFAULT_CODES.employee_advances_account_id) ?? null,
          salaries_expense_account_id: accountIdByCode.get(DEFAULT_CODES.salaries_expense_account_id) ?? null,
          salaries_payable_account_id: accountIdByCode.get(DEFAULT_CODES.salaries_payable_account_id) ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toDomain(created);
    } catch (err) {
      // Same concurrent-getOrCreate race as KyselyTenantSettingsRepository —
      // the UNIQUE(singleton) constraint makes a second INSERT fail; re-read
      // the row the other caller just created instead of propagating.
      if (!isPostgresUniqueViolation(err)) throw err;
      const row = await db.selectFrom('accounting_settings').selectAll().executeTakeFirstOrThrow();
      return toDomain(row);
    }
  }

  async update(db: Kysely<TenantDatabase>, input: UpdateAccountingSettingsInput): Promise<AccountingSettings> {
    const settings = await this.getOrCreate(db);

    const updated = await db
      .updateTable('accounting_settings')
      .set({
        ...(input.accountsReceivableAccountId !== undefined
          ? { accounts_receivable_account_id: input.accountsReceivableAccountId }
          : {}),
        ...(input.inventoryAccountId !== undefined ? { inventory_account_id: input.inventoryAccountId } : {}),
        ...(input.cogsAccountId !== undefined ? { cogs_account_id: input.cogsAccountId } : {}),
        ...(input.salesReturnsContraAccountId !== undefined
          ? { sales_returns_contra_account_id: input.salesReturnsContraAccountId }
          : {}),
        ...(input.revenueAccountId !== undefined ? { revenue_account_id: input.revenueAccountId } : {}),
        ...(input.accountsPayableAccountId !== undefined
          ? { accounts_payable_account_id: input.accountsPayableAccountId }
          : {}),
        ...(input.purchaseExpenseAccountId !== undefined
          ? { purchase_expense_account_id: input.purchaseExpenseAccountId }
          : {}),
        ...(input.cashAccountId !== undefined ? { cash_account_id: input.cashAccountId } : {}),
        ...(input.cashOverShortAccountId !== undefined
          ? { cash_over_short_account_id: input.cashOverShortAccountId }
          : {}),
        ...(input.exchangeGainLossAccountId !== undefined
          ? { exchange_gain_loss_account_id: input.exchangeGainLossAccountId }
          : {}),
        ...(input.grniAccountId !== undefined ? { grni_account_id: input.grniAccountId } : {}),
        ...(input.inventoryAdjustmentAccountId !== undefined
          ? { inventory_adjustment_account_id: input.inventoryAdjustmentAccountId }
          : {}),
        ...(input.openingBalanceEquityAccountId !== undefined
          ? { opening_balance_equity_account_id: input.openingBalanceEquityAccountId }
          : {}),
        ...(input.requireEntryApproval !== undefined ? { require_entry_approval: input.requireEntryApproval } : {}),
        ...(input.reviewAutoEntries !== undefined ? { review_auto_entries: input.reviewAutoEntries } : {}),
        ...(input.retainedEarningsAccountId !== undefined
          ? { retained_earnings_account_id: input.retainedEarningsAccountId }
          : {}),
        ...(input.notesReceivableAccountId !== undefined ? { notes_receivable_account_id: input.notesReceivableAccountId } : {}),
        ...(input.notesPayableAccountId !== undefined ? { notes_payable_account_id: input.notesPayableAccountId } : {}),
        ...(input.employeeAdvancesAccountId !== undefined ? { employee_advances_account_id: input.employeeAdvancesAccountId } : {}),
        ...(input.salariesExpenseAccountId !== undefined ? { salaries_expense_account_id: input.salariesExpenseAccountId } : {}),
        ...(input.salariesPayableAccountId !== undefined ? { salaries_payable_account_id: input.salariesPayableAccountId } : {}),
        ...(input.showDiscountsGross !== undefined ? { show_discounts_gross: input.showDiscountsGross } : {}),
        ...(input.salesDiscountAccountId !== undefined ? { sales_discount_account_id: input.salesDiscountAccountId } : {}),
        ...(input.purchaseAllowancesAccountId !== undefined ? { purchase_allowances_account_id: input.purchaseAllowancesAccountId } : {}),
        ...(input.commissionExpenseAccountId !== undefined ? { commission_expense_account_id: input.commissionExpenseAccountId } : {}),
        ...(input.commissionsPayableAccountId !== undefined ? { commissions_payable_account_id: input.commissionsPayableAccountId } : {}),
        ...(input.otherIncomeAccountId !== undefined ? { other_income_account_id: input.otherIncomeAccountId } : {}),
        ...(input.landedCostClearingAccountId !== undefined
          ? { landed_cost_clearing_account_id: input.landedCostClearingAccountId }
          : {}),
        ...(input.defaultBankAccountId !== undefined ? { default_bank_account_id: input.defaultBankAccountId } : {}),
        ...(input.vatOutputAccountId !== undefined ? { vat_output_account_id: input.vatOutputAccountId } : {}),
        ...(input.vatInputAccountId !== undefined ? { vat_input_account_id: input.vatInputAccountId } : {}),
        ...(input.tableTaxOutputAccountId !== undefined ? { table_tax_output_account_id: input.tableTaxOutputAccountId } : {}),
        ...(input.tableTaxInputAccountId !== undefined ? { table_tax_input_account_id: input.tableTaxInputAccountId } : {}),
        ...(input.withholdingPayableAccountId !== undefined ? { withholding_payable_account_id: input.withholdingPayableAccountId } : {}),
        ...(input.withholdingReceivableAccountId !== undefined ? { withholding_receivable_account_id: input.withholdingReceivableAccountId } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', settings.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(updated);
  }
}
