import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO date (YYYY-MM-DD)');

/**
 * Report DTOs (CLAUDE.md §10 — step 5, Accounting, Stage 2). None of
 * these back a stored table — every one is computed on read from
 * journal_entry_lines + chart_of_accounts. See the terminology map in
 * claude/accounting-module-research.md for how these map to the
 * traditional دفتر الأستاذ / ميزان المراجعة / قوائم مالية names.
 */

// --- دفتر الأستاذ (General Ledger) ---
export const generalLedgerLineSchema = z.object({
  journalEntryId: z.string().uuid(),
  entryNumber: z.string(),
  entryDate: isoDate,
  /** The line's own text, or its entry's description when the line has none. */
  description: z.string().nullable(),
  /** The leaf account of the line — differs per line when the report is for a group account. */
  accountId: z.string().uuid(),
  accountCode: z.string(),
  accountName: z.string(),
  /** The document behind an automatic entry (e.g. 'sales_invoice' + its id), for a link. */
  sourceReferenceType: z.string().nullable(),
  sourceReferenceId: z.string().nullable(),
  debitAmount: moneySchema,
  creditAmount: moneySchema,
  /** Signed per the account's own normalBalance — a running total after this line. */
  runningBalance: moneySchema,
});
export type GeneralLedgerLineDto = z.infer<typeof generalLedgerLineSchema>;

export const generalLedgerReportSchema = z.object({
  accountId: z.string().uuid(),
  accountCode: z.string(),
  accountName: z.string(),
  /** True for a group account: the lines are all its leaf accounts combined. */
  isGroup: z.boolean(),
  branchId: z.string().uuid().nullable(),
  costCenterId: z.string().uuid().nullable(),
  fromDate: isoDate.nullable(),
  toDate: isoDate.nullable(),
  openingBalance: moneySchema,
  lines: z.array(generalLedgerLineSchema),
  closingBalance: moneySchema,
});
export type GeneralLedgerReportDto = z.infer<typeof generalLedgerReportSchema>;

// --- ميزان المراجعة (Trial Balance) ---
export const trialBalanceRowSchema = z.object({
  accountId: z.string().uuid(),
  accountCode: z.string(),
  accountName: z.string(),
  accountType: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
  /** 1 = root account. With a roll-up level, a group row carries its whole subtree. */
  level: z.number().int(),
  isGroup: z.boolean(),
  /** Net balance before fromDate, shown on its debit or credit side (the other is zero). */
  openingDebit: moneySchema,
  openingCredit: moneySchema,
  /** Movement within the period. */
  periodDebit: moneySchema,
  periodCredit: moneySchema,
  /** Net balance at toDate, on its debit or credit side. */
  closingDebit: moneySchema,
  closingCredit: moneySchema,
  /** Cumulative posted debit / credit up to toDate. */
  totalDebit: moneySchema,
  totalCredit: moneySchema,
  /** Closing balance signed per the account category's canonical side. */
  balance: moneySchema,
});
export type TrialBalanceRowDto = z.infer<typeof trialBalanceRowSchema>;

export const trialBalanceTotalsSchema = z.object({
  openingDebit: moneySchema,
  openingCredit: moneySchema,
  periodDebit: moneySchema,
  periodCredit: moneySchema,
  closingDebit: moneySchema,
  closingCredit: moneySchema,
});
export type TrialBalanceTotalsDto = z.infer<typeof trialBalanceTotalsSchema>;

export const trialBalanceReportSchema = z.object({
  /** Same as toDate (kept for the asOfDate-only form). */
  asOfDate: isoDate,
  /** Null when only asOfDate was asked for: no opening, the period is everything up to it. */
  fromDate: isoDate.nullable(),
  toDate: isoDate,
  /** Null = leaf accounts; N = rolled up to tree level N. */
  level: z.number().int().nullable(),
  branchId: z.string().uuid().nullable(),
  costCenterId: z.string().uuid().nullable(),
  currency: z.string(),
  rows: z.array(trialBalanceRowSchema),
  totals: trialBalanceTotalsSchema,
  /** Cumulative posted debit / credit up to toDate across all rows. */
  totalDebit: moneySchema,
  totalCredit: moneySchema,
  /** True when opening, period and closing debit/credit totals each agree. */
  isBalanced: z.boolean(),
});
export type TrialBalanceReportDto = z.infer<typeof trialBalanceReportSchema>;

// --- قائمة الدخل (Income Statement) ---
export const incomeStatementRowSchema = z.object({
  accountId: z.string().uuid(),
  accountCode: z.string(),
  accountName: z.string(),
  amount: moneySchema,
});
export type IncomeStatementRowDto = z.infer<typeof incomeStatementRowSchema>;

export const incomeStatementReportSchema = z.object({
  fromDate: isoDate,
  toDate: isoDate,
  currency: z.string(),
  revenueRows: z.array(incomeStatementRowSchema),
  totalRevenue: moneySchema,
  /** Expense accounts marked cost of sales (isCostOfSales, or under a marked group). */
  costOfSalesRows: z.array(incomeStatementRowSchema),
  totalCostOfSales: moneySchema,
  /** totalRevenue − totalCostOfSales (مجمل الربح). */
  grossProfit: moneySchema,
  /** Operating expenses: every other expense account. */
  expenseRows: z.array(incomeStatementRowSchema),
  totalExpense: moneySchema,
  /** grossProfit − totalExpense (صافي الربح). */
  netIncome: moneySchema,
});
export type IncomeStatementReportDto = z.infer<typeof incomeStatementReportSchema>;

// --- الميزانية العمومية (Balance Sheet) ---
export const balanceSheetRowSchema = z.object({
  accountId: z.string().uuid(),
  accountCode: z.string(),
  accountName: z.string(),
  amount: moneySchema,
});
export type BalanceSheetRowDto = z.infer<typeof balanceSheetRowSchema>;

export const balanceSheetReportSchema = z.object({
  asOfDate: isoDate,
  currency: z.string(),
  assetRows: z.array(balanceSheetRowSchema),
  totalAssets: moneySchema,
  liabilityRows: z.array(balanceSheetRowSchema),
  totalLiabilities: moneySchema,
  equityRows: z.array(balanceSheetRowSchema),
  /**
   * Net income for the period from the fiscal year containing asOfDate
   * up to asOfDate, computed the same way the income statement computes
   * it — NOT posted to the equity account 34 (أرباح العام الحالي) as a
   * real closing entry (that's a separate year-end-closing process, not
   * built in this stage, see claude/accounting-module-status.md). Added
   * here as a memo line so the balance sheet still balances
   * (assets = liabilities + equity) before closing entries exist.
   */
  /** Earlier fiscal years' profit not yet closed into equity (memo line). */
  priorYearsEarnings: moneySchema,
  currentYearEarnings: moneySchema,
  totalEquity: moneySchema,
  /** True when totalAssets === totalLiabilities + totalEquity. */
  isBalanced: z.boolean(),
});
export type BalanceSheetReportDto = z.infer<typeof balanceSheetReportSchema>;

// --- قائمة التدفقات النقدية (Cash Flow Statement, indirect method) ---
export const cashFlowRowSchema = z.object({
  accountId: z.string().uuid(),
  accountCode: z.string(),
  accountName: z.string(),
  /** Already the account's cash EFFECT for the period, not its raw balance change. */
  changeAmount: moneySchema,
});
export type CashFlowRowDto = z.infer<typeof cashFlowRowSchema>;

export const cashFlowReportSchema = z.object({
  fromDate: isoDate,
  toDate: isoDate,
  currency: z.string(),
  netIncome: moneySchema,
  adjustments: z.array(cashFlowRowSchema),
  netCashFromOperations: moneySchema,
  openingCash: moneySchema,
  closingCash: moneySchema,
  /** True when netIncome + sum(adjustments) equals closingCash - openingCash. */
  isConsistent: z.boolean(),
});
export type CashFlowReportDto = z.infer<typeof cashFlowReportSchema>;

/** One tax rule's totals in a VAT return period (from the documents' stored tax snapshots). */
export const vatReturnRowSchema = z.object({
  direction: z.enum(['output', 'input']),
  kind: z.enum(['vat', 'table', 'withholding']),
  taxRuleId: z.string(),
  name: z.string(),
  rate: z.string(),
  etaType: z.string().nullable(),
  etaSubtype: z.string().nullable(),
  currency: z.string(),
  baseMinorUnits: z.string(),
  amountMinorUnits: z.string(),
  documentCount: z.number().int(),
});
export type VatReturnRowDto = z.infer<typeof vatReturnRowSchema>;

/**
 * VAT return (إقرار ضريبة القيمة المضافة) for a period: output VAT on sales
 * (credit notes deducted), input VAT on purchases, the net payable (negative =
 * a credit to carry forward), plus table tax and withholding totals.
 */
export const vatReturnSchema = z.object({
  from: z.string(),
  to: z.string(),
  currency: z.string(),
  rows: z.array(vatReturnRowSchema),
  outputVatMinorUnits: z.string(),
  inputVatMinorUnits: z.string(),
  netVatPayableMinorUnits: z.string(),
  tableTaxMinorUnits: z.string(),
  withholdingByCustomersMinorUnits: z.string(),
  withholdingFromSuppliersMinorUnits: z.string(),
});
export type VatReturnDto = z.infer<typeof vatReturnSchema>;
