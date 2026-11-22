import type { Money } from '@erp-platform/shared-kernel';
import type { AccountType } from './chart-of-account.entity';

/**
 * Report shapes (CLAUDE.md §10 — step 5, Accounting, Stage 2/2b). None
 * of these are persisted — every one is computed on read by
 * AccountingReportsService from journal_entry_lines + chart_of_accounts.
 * See the terminology map in claude/accounting-module-research.md.
 */

export interface GeneralLedgerLine {
  journalEntryId: string;
  entryNumber: string;
  entryDate: string;
  /** The line's text, or its entry's description when the line has none. */
  description: string | null;
  /** The leaf account of this line (differs per line in a group account's ledger). */
  accountId: string;
  accountCode: string;
  accountName: string;
  /** The document behind an automatic entry, for a link from the ledger. */
  sourceReferenceType: string | null;
  sourceReferenceId: string | null;
  debitAmount: Money;
  creditAmount: Money;
  /** Signed per the account's own normalBalance — running total after this line. */
  runningBalance: Money;
}

export interface GeneralLedgerReport {
  accountId: string;
  accountCode: string;
  accountName: string;
  /** True when the account is a group: lines are every leaf under it combined. */
  isGroup: boolean;
  branchId: string | null;
  costCenterId: string | null;
  fromDate: string | null;
  toDate: string | null;
  openingBalance: Money;
  lines: GeneralLedgerLine[];
  closingBalance: Money;
}

export interface TrialBalanceRow {
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: AccountType;
  /** 1 = root. A rolled-up row is a group account carrying its subtree's totals. */
  level: number;
  isGroup: boolean;
  /** Net balance before fromDate, on its debit or credit side (the other is zero). */
  openingDebit: Money;
  openingCredit: Money;
  /** Movement within [fromDate, toDate]. */
  periodDebit: Money;
  periodCredit: Money;
  /** Net balance at toDate, on its debit or credit side. */
  closingDebit: Money;
  closingCredit: Money;
  /** Cumulative posted debit / credit up to toDate (opening sums + period sums). */
  totalDebit: Money;
  totalCredit: Money;
  /** Closing balance signed per the account category's canonical side. */
  balance: Money;
}

export interface TrialBalanceTotals {
  openingDebit: Money;
  openingCredit: Money;
  periodDebit: Money;
  periodCredit: Money;
  closingDebit: Money;
  closingCredit: Money;
}

export interface TrialBalanceReport {
  /** Same as toDate — kept for callers of the asOfDate-only form. */
  asOfDate: string;
  /** Null when only asOfDate was given: no opening columns, the period is everything up to it. */
  fromDate: string | null;
  toDate: string;
  /** Null = leaf accounts; N = rolled up to level N. */
  level: number | null;
  branchId: string | null;
  costCenterId: string | null;
  currency: string;
  rows: TrialBalanceRow[];
  totals: TrialBalanceTotals;
  totalDebit: Money;
  totalCredit: Money;
  isBalanced: boolean;
}

export interface IncomeStatementRow {
  accountId: string;
  accountCode: string;
  accountName: string;
  amount: Money;
}

export interface IncomeStatementReport {
  fromDate: string;
  toDate: string;
  currency: string;
  revenueRows: IncomeStatementRow[];
  totalRevenue: Money;
  /** Expense accounts flagged as cost of sales (chart_of_accounts.is_cost_of_sales, or under a flagged group). */
  costOfSalesRows: IncomeStatementRow[];
  totalCostOfSales: Money;
  /** totalRevenue − totalCostOfSales (مجمل الربح). */
  grossProfit: Money;
  /** The remaining expense accounts (operating expenses). */
  expenseRows: IncomeStatementRow[];
  /** Operating expenses only — cost of sales is not included. */
  totalExpense: Money;
  /** grossProfit − totalExpense (صافي الربح). */
  netIncome: Money;
}

export interface BalanceSheetRow {
  accountId: string;
  accountCode: string;
  accountName: string;
  amount: Money;
}

export interface BalanceSheetReport {
  asOfDate: string;
  currency: string;
  assetRows: BalanceSheetRow[];
  totalAssets: Money;
  liabilityRows: BalanceSheetRow[];
  totalLiabilities: Money;
  equityRows: BalanceSheetRow[];
  /** Memo line, not a posted closing entry — see AccountingReportsService.balanceSheet(). */
  /** Earlier fiscal years' profit not yet closed into equity (memo line). */
  priorYearsEarnings: Money;
  currentYearEarnings: Money;
  totalEquity: Money;
  isBalanced: boolean;
}

export interface CashFlowRow {
  accountId: string;
  accountCode: string;
  accountName: string;
  /** Already flipped to its cash EFFECT, not the raw balance change — see AccountingReportsService.cashFlowStatement(). */
  changeAmount: Money;
}

/**
 * قائمة التدفقات النقدية — indirect method, single "operating activities"
 * section. See AccountingReportsService.cashFlowStatement() for the full
 * reasoning: this platform has no chart-of-accounts field yet classifying
 * an account as operating/investing/financing, so a traditional
 * three-section statement isn't honestly derivable from today's data —
 * building one would mean inventing a new domain concept, which this
 * report deliberately avoids (see claude/competitive-differentiation-strategy.md,
 * 2026-09-12, which flagged this as "likely derivable from existing GL
 * data" only for the simpler reconciliation shape below).
 */
export interface CashFlowReport {
  fromDate: string;
  toDate: string;
  currency: string;
  netIncome: Money;
  /** Every non-cash asset/liability/equity account whose balance moved during the period, signed by its cash EFFECT (an asset increase is a use of cash, shown negative). */
  adjustments: CashFlowRow[];
  netCashFromOperations: Money;
  openingCash: Money;
  closingCash: Money;
  /** netIncome + sum(adjustments) should equal closingCash - openingCash — false flags a real inconsistency worth investigating, same spirit as TrialBalanceReport.isBalanced. */
  isConsistent: boolean;
}
