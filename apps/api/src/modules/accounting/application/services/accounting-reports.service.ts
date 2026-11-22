import { readTaxReport, readTaxTotalsByDate } from '../../../../shared/taxes/tax-report-reader';
import { LedgerAmountService } from './ledger-amount.service';
import { listCashAccountIds } from './treasury-account-resolver';
import { YEAR_END_CLOSING_SOURCE } from '../../domain/journal-entry.entity';
import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { CHART_OF_ACCOUNT_REPOSITORY, type ChartOfAccountRepository } from '../ports/chart-of-account.repository';
import {
  JOURNAL_ENTRY_LINE_REPOSITORY,
  type JournalEntryLineRepository,
  type AccountMoneyTotals,
} from '../ports/journal-entry-line.repository';
import { ACCOUNTING_PERIOD_REPOSITORY, type AccountingPeriodRepository } from '../ports/accounting-period.repository';
import { FISCAL_YEAR_REPOSITORY, type FiscalYearRepository } from '../ports/fiscal-year.repository';
import { ACCOUNTING_SETTINGS_REPOSITORY, type AccountingSettingsRepository } from '../ports/accounting-settings.repository';
import { BANK_ACCOUNT_REPOSITORY, type BankAccountRepository } from '../ports/bank-account.repository';
import type { ChartOfAccount } from '../../domain/chart-of-account.entity';
import type {
  GeneralLedgerReport,
  GeneralLedgerLine,
  TrialBalanceReport,
  TrialBalanceRow,
  IncomeStatementReport,
  BalanceSheetReport,
  CashFlowReport,
  CashFlowRow,
} from '../../domain/accounting-report.entity';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';
import { categoryCanonicalSide } from './account-balance-sign';
import {
  accountLevel,
  indexById,
  isCostOfSalesAccount,
  leafDescendants,
  rollUpTarget,
} from '../../domain/account-tree';

/** Optional dimension filters shared by the ledger reports. */
export interface ReportDimensionFilters {
  costCenterId?: string;
  branchId?: string;
  /** A branch-limited user's branches (set by BranchAccessInterceptor, never by the client). */
  branchIds?: string[];
}

/**
 * Read-only reports (CLAUDE.md §10 — step 5, Accounting, Stage 2/2b).
 * None of these back a stored table — every one is computed here from
 * journal_entry_lines + chart_of_accounts, filtered to status='posted'
 * only (a draft or cancelled entry never affects a balance). See the
 * terminology map in claude/accounting-module-research.md for how these
 * map to دفتر الأستاذ / ميزان المراجعة / القوائم المالية.
 *
 * Every amount is signed using categoryCanonicalSide(accountType), not
 * each account's own normalBalance — see that helper's own comment for
 * why (contra accounts must net correctly into their category's total).
 *
 * Repositories from other Accounting entities (chart of accounts, fiscal
 * years, accounting periods) are injected directly here rather than
 * through their own services — same "direct repository read across
 * entities in the same module" pattern already used by e.g.
 * GoodsReceiptsService reading PurchaseOrderRepository in Purchases —
 * this service only ever reads their data, never their business rules.
 */
@Injectable()
export class AccountingReportsService {
  constructor(
    @Inject(CHART_OF_ACCOUNT_REPOSITORY) private readonly accounts: ChartOfAccountRepository,
    @Inject(JOURNAL_ENTRY_LINE_REPOSITORY) private readonly journalEntryLines: JournalEntryLineRepository,
    @Inject(ACCOUNTING_PERIOD_REPOSITORY) private readonly accountingPeriods: AccountingPeriodRepository,
    @Inject(FISCAL_YEAR_REPOSITORY) private readonly fiscalYears: FiscalYearRepository,
    @Inject(ACCOUNTING_SETTINGS_REPOSITORY) private readonly accountingSettings: AccountingSettingsRepository,
    @Inject(BANK_ACCOUNT_REPOSITORY) private readonly bankAccounts: BankAccountRepository,
    private readonly tenantSettings: TenantSettingsService,
    private readonly ledgerAmounts: LedgerAmountService,
  ) {}

  private moneyFromTotals(totals: AccountMoneyTotals, currency: string): { debit: Money; credit: Money } {
    return {
      debit: Money.fromMinorUnits(BigInt(totals.totalDebitMinorUnits), currency),
      credit: Money.fromMinorUnits(BigInt(totals.totalCreditMinorUnits), currency),
    };
  }

  private buildAmountRows(
    accounts: ChartOfAccount[],
    sums: Record<string, AccountMoneyTotals>,
    currency: string,
  ): { rows: { accountId: string; accountCode: string; accountName: string; amount: Money }[]; total: Money } {
    let total = Money.zero(currency);
    const rows: { accountId: string; accountCode: string; accountName: string; amount: Money }[] = [];
    for (const account of accounts) {
      const totals = sums[account.id];
      if (!totals) continue;
      const { debit, credit } = this.moneyFromTotals(totals, currency);
      const side = categoryCanonicalSide(account.accountType);
      const amount = side === 'debit' ? debit.subtract(credit) : credit.subtract(debit);
      rows.push({ accountId: account.id, accountCode: account.code, accountName: account.name, amount });
      total = total.add(amount);
    }
    rows.sort((a, b) => a.accountCode.localeCompare(b.accountCode));
    return { rows, total };
  }

  /** Sum of totals over a set of accounts (a group account's leaves). */
  private sumTotals(sums: Record<string, AccountMoneyTotals>, accountIds: string[]): AccountMoneyTotals {
    let debit = 0n;
    let credit = 0n;
    for (const id of accountIds) {
      const totals = sums[id];
      if (!totals) continue;
      debit += BigInt(totals.totalDebitMinorUnits);
      credit += BigInt(totals.totalCreditMinorUnits);
    }
    return { totalDebitMinorUnits: debit.toString(), totalCreditMinorUnits: credit.toString() };
  }

  /**
   * دفتر الأستاذ — every posted line touching one account, with a running balance. A group
   * account's ledger combines all the leaf accounts under it (each line names its account).
   * Optional branch / cost-center filters narrow both the opening balance and the lines.
   */
  async generalLedger(
    db: Kysely<TenantDatabase>,
    accountId: string,
    fromDate?: string,
    toDate?: string,
    options: ReportDimensionFilters = {},
  ): Promise<GeneralLedgerReport> {
    const allAccounts = await this.accounts.list(db);
    const account = allAccounts.find((a) => a.id === accountId);
    if (!account) throw entityNotFound('CHART_OF_ACCOUNT', accountId);

    const leaves = leafDescendants(allAccounts, account.id);
    const leafIds = leaves.map((a) => a.id);
    const leafById = indexById(leaves);

    const currency = (await this.tenantSettings.get(db)).currencyCode;
    const side = categoryCanonicalSide(account.accountType);
    const filters = { costCenterId: options.costCenterId, branchId: options.branchId, branchIds: options.branchIds };

    const openingTotals = fromDate
      ? this.sumTotals(
          await this.journalEntryLines.sumPostedByAccounts(db, leafIds, undefined, dayBefore(fromDate), filters),
          leafIds,
        )
      : { totalDebitMinorUnits: '0', totalCreditMinorUnits: '0' };
    const { debit: openingDebit, credit: openingCredit } = this.moneyFromTotals(openingTotals, currency);
    let running = side === 'debit' ? openingDebit.subtract(openingCredit) : openingCredit.subtract(openingDebit);
    const openingBalance = running;

    const rawLines = await this.journalEntryLines.listPostedByAccounts(db, leafIds, { fromDate, toDate, ...filters });
    const lines: GeneralLedgerLine[] = rawLines.map((raw) => {
      const debit = Money.fromMinorUnits(BigInt(raw.debitAmountMinorUnits), currency);
      const credit = Money.fromMinorUnits(BigInt(raw.creditAmountMinorUnits), currency);
      running = side === 'debit' ? running.add(debit).subtract(credit) : running.add(credit).subtract(debit);
      const lineAccount = leafById.get(raw.accountId);
      return {
        journalEntryId: raw.journalEntryId,
        entryNumber: raw.entryNumber,
        entryDate: raw.entryDate,
        description: raw.description,
        accountId: raw.accountId,
        accountCode: lineAccount?.code ?? '',
        accountName: lineAccount?.name ?? '',
        sourceReferenceType: raw.sourceReferenceType,
        sourceReferenceId: raw.sourceReferenceId,
        debitAmount: debit,
        creditAmount: credit,
        runningBalance: running,
      };
    });

    return {
      accountId: account.id,
      accountCode: account.code,
      accountName: account.name,
      isGroup: account.isGroup,
      branchId: options.branchId ?? null,
      costCenterId: options.costCenterId ?? null,
      fromDate: fromDate ?? null,
      toDate: toDate ?? null,
      openingBalance,
      lines,
      closingBalance: running,
    };
  }

  /**
   * ميزان المراجعة — opening balance, period movement and closing balance per account.
   *
   * Without fromDate (the original asOfDate-only form) the opening columns are zero and the
   * period is everything posted up to toDate. With `level`, every leaf rolls up into its
   * ancestor at that level (a leaf above it stays itself), so the rows still add up to the
   * totals; without it, leaf accounts are listed. Accounts with no activity are left out.
   * The year-end closing entry is included: it is a real posting that moves balances.
   */
  async trialBalance(
    db: Kysely<TenantDatabase>,
    params: { toDate: string; fromDate?: string; level?: number } & ReportDimensionFilters,
  ): Promise<TrialBalanceReport> {
    const { toDate, fromDate, level } = params;
    const currency = (await this.tenantSettings.get(db)).currencyCode;
    const allAccounts = await this.accounts.list(db);
    const byId = indexById(allAccounts);
    const leafAccounts = allAccounts.filter((a) => !a.isGroup);
    const leafIds = leafAccounts.map((a) => a.id);
    const filters = { costCenterId: params.costCenterId, branchId: params.branchId, branchIds: params.branchIds };

    const openingSums = fromDate
      ? await this.journalEntryLines.sumPostedByAccounts(db, leafIds, undefined, dayBefore(fromDate), filters)
      : {};
    const periodSums = await this.journalEntryLines.sumPostedByAccounts(db, leafIds, fromDate, toDate, filters);

    interface Bucket {
      account: ChartOfAccount;
      openingDebit: bigint;
      openingCredit: bigint;
      periodDebit: bigint;
      periodCredit: bigint;
    }
    const buckets = new Map<string, Bucket>();
    for (const leaf of leafAccounts) {
      const opening = openingSums[leaf.id];
      const period = periodSums[leaf.id];
      if (!opening && !period) continue; // no posted activity — omitted, matching typical trial-balance practice
      const target = level ? rollUpTarget(leaf, level, byId) : leaf;
      const bucket = buckets.get(target.id) ?? {
        account: target,
        openingDebit: 0n,
        openingCredit: 0n,
        periodDebit: 0n,
        periodCredit: 0n,
      };
      bucket.openingDebit += BigInt(opening?.totalDebitMinorUnits ?? '0');
      bucket.openingCredit += BigInt(opening?.totalCreditMinorUnits ?? '0');
      bucket.periodDebit += BigInt(period?.totalDebitMinorUnits ?? '0');
      bucket.periodCredit += BigInt(period?.totalCreditMinorUnits ?? '0');
      buckets.set(target.id, bucket);
    }

    const money = (minor: bigint) => Money.fromMinorUnits(minor, currency);
    const split = (net: bigint) => ({ debit: net > 0n ? net : 0n, credit: net < 0n ? -net : 0n });
    const totals = { openingDebit: 0n, openingCredit: 0n, periodDebit: 0n, periodCredit: 0n, closingDebit: 0n, closingCredit: 0n };
    let cumulativeDebit = 0n;
    let cumulativeCredit = 0n;

    const rows: TrialBalanceRow[] = [];
    for (const bucket of buckets.values()) {
      const { account } = bucket;
      const opening = split(bucket.openingDebit - bucket.openingCredit);
      const closingNet = bucket.openingDebit - bucket.openingCredit + bucket.periodDebit - bucket.periodCredit;
      const closing = split(closingNet);
      const totalDebit = bucket.openingDebit + bucket.periodDebit;
      const totalCredit = bucket.openingCredit + bucket.periodCredit;
      const side = categoryCanonicalSide(account.accountType);
      rows.push({
        accountId: account.id,
        accountCode: account.code,
        accountName: account.name,
        accountType: account.accountType,
        level: accountLevel(account, byId),
        isGroup: account.isGroup,
        openingDebit: money(opening.debit),
        openingCredit: money(opening.credit),
        periodDebit: money(bucket.periodDebit),
        periodCredit: money(bucket.periodCredit),
        closingDebit: money(closing.debit),
        closingCredit: money(closing.credit),
        totalDebit: money(totalDebit),
        totalCredit: money(totalCredit),
        balance: money(side === 'debit' ? closingNet : -closingNet),
      });
      totals.openingDebit += opening.debit;
      totals.openingCredit += opening.credit;
      totals.periodDebit += bucket.periodDebit;
      totals.periodCredit += bucket.periodCredit;
      totals.closingDebit += closing.debit;
      totals.closingCredit += closing.credit;
      cumulativeDebit += totalDebit;
      cumulativeCredit += totalCredit;
    }
    rows.sort((a, b) => a.accountCode.localeCompare(b.accountCode));

    return {
      asOfDate: toDate,
      fromDate: fromDate ?? null,
      toDate,
      level: level ?? null,
      branchId: params.branchId ?? null,
      costCenterId: params.costCenterId ?? null,
      currency,
      rows,
      totals: {
        openingDebit: money(totals.openingDebit),
        openingCredit: money(totals.openingCredit),
        periodDebit: money(totals.periodDebit),
        periodCredit: money(totals.periodCredit),
        closingDebit: money(totals.closingDebit),
        closingCredit: money(totals.closingCredit),
      },
      totalDebit: money(cumulativeDebit),
      totalCredit: money(cumulativeCredit),
      // A branch / cost-center filter keeps only some lines of an entry, so the columns need not
      // balance then: the check only applies to the unfiltered company-wide balance.
      isBalanced:
        Boolean(params.branchId || params.branchIds?.length || params.costCenterId) ||
        (totals.periodDebit === totals.periodCredit &&
          totals.openingDebit === totals.openingCredit &&
          totals.closingDebit === totals.closingCredit),
    };
  }

  /** Accounts COGS is posted to: the settings mapping and every product category's COGS account. */
  private async cogsTargetAccountIds(db: Kysely<TenantDatabase>): Promise<Set<string>> {
    const settings = await this.accountingSettings.getOrCreate(db);
    const categories = await db
      .selectFrom('product_categories')
      .select('cogs_account_id')
      .where('cogs_account_id', 'is not', null)
      .execute();
    return new Set(
      [settings.cogsAccountId, ...categories.map((c) => c.cogs_account_id)].filter((id): id is string => Boolean(id)),
    );
  }

  /**
   * قائمة الدخل — revenue, cost of sales, gross profit, operating expenses and net profit over a
   * date range, net of contra accounts. Cost of sales = expense accounts flagged
   * is_cost_of_sales (or under a flagged group, migration 0133).
   */
  async incomeStatement(
    db: Kysely<TenantDatabase>,
    fromDate: string,
    toDate: string,
    options: ReportDimensionFilters = {},
  ): Promise<IncomeStatementReport> {
    const currency = (await this.tenantSettings.get(db)).currencyCode;
    const allAccounts = await this.accounts.list(db);
    const byId = indexById(allAccounts);
    const revenueAccounts = allAccounts.filter((a) => !a.isGroup && a.accountType === 'revenue');
    const allExpenseAccounts = allAccounts.filter((a) => !a.isGroup && a.accountType === 'expense');
    // Cost of sales = the flag (migration 0133) OR any account COGS is actually posted to: the COGS
    // mapping and every product category's COGS account (migration 0135), with their subtrees.
    const cogsTargets = await this.cogsTargetAccountIds(db);
    const isCostOfSales = (a: (typeof allExpenseAccounts)[number]) =>
      isCostOfSalesAccount(a, byId) || ancestorIds(a, byId).some((id) => cogsTargets.has(id));
    const costOfSalesAccounts = allExpenseAccounts.filter(isCostOfSales);
    const operatingExpenseAccounts = allExpenseAccounts.filter((a) => !isCostOfSales(a));
    // The year-end closing entry empties these accounts into retained
    // earnings; it is not the year's activity, so the statement leaves it out.
    const sums = await this.journalEntryLines.sumPostedByAccounts(
      db,
      [...revenueAccounts, ...allExpenseAccounts].map((a) => a.id),
      fromDate,
      toDate,
      { excludeSourceReferenceTypes: [YEAR_END_CLOSING_SOURCE], costCenterId: options.costCenterId, branchId: options.branchId, branchIds: options.branchIds },
    );

    const revenue = this.buildAmountRows(revenueAccounts, sums, currency);
    const costOfSales = this.buildAmountRows(costOfSalesAccounts, sums, currency);
    const expense = this.buildAmountRows(operatingExpenseAccounts, sums, currency);
    const grossProfit = revenue.total.subtract(costOfSales.total);

    return {
      fromDate,
      toDate,
      currency,
      revenueRows: revenue.rows,
      totalRevenue: revenue.total,
      costOfSalesRows: costOfSales.rows,
      totalCostOfSales: costOfSales.total,
      grossProfit,
      expenseRows: expense.rows,
      totalExpense: expense.total,
      netIncome: grossProfit.subtract(expense.total),
    };
  }

  /**
   * الميزانية العمومية — asset/liability/equity balances as of a date,
   * plus a currentYearEarnings memo line (see BalanceSheetReport's own
   * doc comment: computed the same way the income statement computes
   * it, NOT a posted closing entry — no year-end closing process exists
   * yet).
   */
  /** Revenue − expense over posted entries in [fromDate, toDate] (open start when undefined). */
  private async netIncomeBetween(
    db: Kysely<TenantDatabase>,
    fromDate: string | undefined,
    toDate: string,
    currency: string,
  ): Promise<Money> {
    const allAccounts = await this.accounts.list(db);
    const revenueAccounts = allAccounts.filter((a) => !a.isGroup && a.accountType === 'revenue');
    const expenseAccounts = allAccounts.filter((a) => !a.isGroup && a.accountType === 'expense');
    const sums = await this.journalEntryLines.sumPostedByAccounts(
      db,
      [...revenueAccounts, ...expenseAccounts].map((a) => a.id),
      fromDate,
      toDate,
    );
    const revenue = this.buildAmountRows(revenueAccounts, sums, currency);
    const expense = this.buildAmountRows(expenseAccounts, sums, currency);
    return revenue.total.subtract(expense.total);
  }

  async balanceSheet(db: Kysely<TenantDatabase>, asOfDate: string): Promise<BalanceSheetReport> {
    const currency = (await this.tenantSettings.get(db)).currencyCode;
    const allAccounts = await this.accounts.list(db);
    const assetAccounts = allAccounts.filter((a) => !a.isGroup && a.accountType === 'asset');
    const liabilityAccounts = allAccounts.filter((a) => !a.isGroup && a.accountType === 'liability');
    const equityAccounts = allAccounts.filter((a) => !a.isGroup && a.accountType === 'equity');
    const sums = await this.journalEntryLines.sumPostedByAccounts(
      db,
      [...assetAccounts, ...liabilityAccounts, ...equityAccounts].map((a) => a.id),
      undefined,
      asOfDate,
    );

    const assets = this.buildAmountRows(assetAccounts, sums, currency);
    const liabilities = this.buildAmountRows(liabilityAccounts, sums, currency);
    const equity = this.buildAmountRows(equityAccounts, sums, currency);

    // Profit not yet closed into equity, split at the start of asOfDate's
    // fiscal year: earlier years' unclosed profit + this year's to date.
    // Without a covering fiscal year, everything counts as this year's.
    // Stays correct once year-end closing entries exist (closed revenue and
    // expense accounts then net to zero for those years).
    let fiscalYearStart: string | null = null;
    const period = await this.accountingPeriods.findByDate(db, asOfDate);
    if (period) fiscalYearStart = (await this.fiscalYears.findById(db, period.fiscalYearId))?.startDate ?? null;
    const priorYearsEarnings = fiscalYearStart
      ? await this.netIncomeBetween(db, undefined, dayBefore(fiscalYearStart), currency)
      : Money.zero(currency);
    const currentYearEarnings = await this.netIncomeBetween(db, fiscalYearStart ?? undefined, asOfDate, currency);

    const totalEquity = equity.total.add(priorYearsEarnings).add(currentYearEarnings);

    return {
      asOfDate,
      currency,
      assetRows: assets.rows,
      totalAssets: assets.total,
      liabilityRows: liabilities.rows,
      totalLiabilities: liabilities.total,
      equityRows: equity.rows,
      priorYearsEarnings,
      currentYearEarnings,
      totalEquity,
      isBalanced: assets.total.equals(liabilities.total.add(totalEquity)),
    };
  }

  /**
   * قائمة التدفقات النقدية — indirect method, "operating activities" only.
   * See CashFlowReport's own doc comment for why this is one section, not
   * three: this platform has no operating/investing/financing
   * classification on chart_of_accounts, and adding one is a real new
   * domain concept, not a quick report — deliberately out of scope here.
   *
   * "Cash and cash equivalents" is taken from data that already exists,
   * rather than a new "is this a cash account" flag: AccountingSettings'
   * own designated cashAccountId (Stage 6, used for POS Cash Over/Short)
   * plus every active BankAccount's linked GL account (Stage 5) — exactly
   * the accounts a tenant has told this platform represent cash on hand
   * or in a bank.
   *
   * Every non-cash asset/liability/equity account's balance MOVEMENT
   * during the period (not its cumulative balance) is its own cash
   * adjustment line: an increase in a non-cash asset consumes cash
   * (negated), while an increase in a liability or equity balance is a
   * source of cash (kept as-is) — the standard indirect-method sign
   * flip, applied per categoryCanonicalSide(). netIncome plus every
   * adjustment should reconcile exactly to the change in cash balances
   * over the same period; isConsistent checks that independently
   * computed opening/closing cash agree, the same "compute two ways and
   * assert" discipline as TrialBalanceReport.isBalanced.
   */
  async cashFlowStatement(db: Kysely<TenantDatabase>, fromDate: string, toDate: string): Promise<CashFlowReport> {
    const currency = (await this.tenantSettings.get(db)).currencyCode;

    const settings = await this.accountingSettings.getOrCreate(db);
    const cashAccountIds = await listCashAccountIds(db, settings);

    const netIncome = (await this.incomeStatement(db, fromDate, toDate)).netIncome;

    const allAccounts = await this.accounts.list(db);
    const nonCashAccounts = allAccounts.filter(
      (a) =>
        !a.isGroup &&
        (a.accountType === 'asset' || a.accountType === 'liability' || a.accountType === 'equity') &&
        !cashAccountIds.includes(a.id),
    );
    // Same rule as the income statement: the closing entry's move into
    // retained earnings is not a balance change that generated cash.
    const periodSums = await this.journalEntryLines.sumPostedByAccounts(
      db,
      nonCashAccounts.map((a) => a.id),
      fromDate,
      toDate,
      { excludeSourceReferenceTypes: [YEAR_END_CLOSING_SOURCE] },
    );

    const adjustments: CashFlowRow[] = [];
    let netCashFromOperations = netIncome;
    for (const account of nonCashAccounts) {
      const totals = periodSums[account.id];
      if (!totals) continue;
      const { debit, credit } = this.moneyFromTotals(totals, currency);
      const side = categoryCanonicalSide(account.accountType);
      const change = side === 'debit' ? debit.subtract(credit) : credit.subtract(debit);
      if (change.isZero()) continue;
      // Asset increase -> use of cash (flip sign). Liability/equity
      // increase -> source of cash (keep as-is).
      const cashEffect = account.accountType === 'asset' ? Money.zero(currency).subtract(change) : change;
      adjustments.push({
        accountId: account.id,
        accountCode: account.code,
        accountName: account.name,
        changeAmount: cashEffect,
      });
      netCashFromOperations = netCashFromOperations.add(cashEffect);
    }
    adjustments.sort((a, b) => a.accountCode.localeCompare(b.accountCode));

    let openingCash = Money.zero(currency);
    for (const id of cashAccountIds) {
      const totals = await this.journalEntryLines.sumPostedByAccountBefore(db, id, fromDate);
      const { debit, credit } = this.moneyFromTotals(totals, currency);
      openingCash = openingCash.add(debit.subtract(credit));
    }

    let closingCash = Money.zero(currency);
    if (cashAccountIds.length > 0) {
      const closingSums = await this.journalEntryLines.sumPostedByAccounts(db, cashAccountIds, undefined, toDate);
      for (const id of cashAccountIds) {
        const totals = closingSums[id];
        if (!totals) continue;
        const { debit, credit } = this.moneyFromTotals(totals, currency);
        closingCash = closingCash.add(debit.subtract(credit));
      }
    }

    return {
      fromDate,
      toDate,
      currency,
      netIncome,
      adjustments,
      netCashFromOperations,
      openingCash,
      closingCash,
      isConsistent: netCashFromOperations.equals(closingCash.subtract(openingCash)),
    };
  }

  /**
   * VAT return for a period, built from the stored tax snapshot of every
   * posted invoice and issued credit note (shared/taxes/tax-report-reader).
   * Rows are in the documents' currency; the totals are in the tenant
   * currency, foreign-currency tax converted at each document's date — the
   * same rate the ledger posted it at.
   */
  async vatReturn(db: Kysely<TenantDatabase>, from: string, to: string, tenantCurrency: string) {
    const rows = await readTaxReport(db, { from, to });
    const totals = new Map<string, bigint>();
    for (const entry of await readTaxTotalsByDate(db, { from, to })) {
      let amount = BigInt(entry.amountMinorUnits);
      if (amount !== 0n && entry.currency !== tenantCurrency) {
        const abs = amount < 0n ? -amount : amount;
        const ledger = await this.ledgerAmounts.toLedger(
          db,
          { amountMinorUnits: abs.toString(), currency: entry.currency },
          entry.documentDate,
        );
        amount = amount < 0n ? -BigInt(ledger.amountMinorUnits) : BigInt(ledger.amountMinorUnits);
      }
      const key = `${entry.direction}|${entry.kind}`;
      totals.set(key, (totals.get(key) ?? 0n) + amount);
    }
    const sum = (direction: 'output' | 'input', kind: 'vat' | 'table' | 'withholding') =>
      totals.get(`${direction}|${kind}`) ?? 0n;
    const outputVat = sum('output', 'vat');
    const inputVat = sum('input', 'vat');
    return {
      from,
      to,
      currency: tenantCurrency,
      rows,
      outputVatMinorUnits: outputVat.toString(),
      inputVatMinorUnits: inputVat.toString(),
      netVatPayableMinorUnits: (outputVat - inputVat).toString(),
      tableTaxMinorUnits: sum('output', 'table').toString(),
      withholdingByCustomersMinorUnits: sum('output', 'withholding').toString(),
      withholdingFromSuppliersMinorUnits: sum('input', 'withholding').toString(),
    };
  }
}

/** 'YYYY-MM-DD' minus one day (UTC; date-only values carry no time zone). */
function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** The account and all its ancestors' ids (cycle-safe). */
function ancestorIds(
  account: { id: string; parentId: string | null },
  byId: Map<string, { id: string; parentId: string | null }>,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  let current: { id: string; parentId: string | null } | undefined = account;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    ids.push(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return ids;
}
