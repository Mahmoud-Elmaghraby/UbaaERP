import { z } from 'zod';

/**
 * Default-account mapping (CLAUDE.md §10 — step 5, Accounting, Stages
 * 6/7 and 3). See migration 0052's own comment for the original four
 * fields, and migration 0054's for revenueAccountId/
 * accountsPayableAccountId/purchaseExpenseAccountId (Sales/Purchases
 * invoice auto-posting), migration 0061's for cashAccountId/
 * cashOverShortAccountId (POS feature Stage 1), and migration 0073's for
 * exchangeGainLossAccountId (multi-currency Phase 1,
 * claude/multi-currency-strategy.md) — a true singleton, GET+PATCH only,
 * same shape as tenantSettingsSchema.
 */
export const accountingSettingsSchema = z.object({
  id: z.guid(),
  accountsReceivableAccountId: z.guid().nullable(),
  inventoryAccountId: z.guid().nullable(),
  cogsAccountId: z.guid().nullable(),
  salesReturnsContraAccountId: z.guid().nullable(),
  revenueAccountId: z.guid().nullable(),
  accountsPayableAccountId: z.guid().nullable(),
  purchaseExpenseAccountId: z.guid().nullable(),
  cashAccountId: z.guid().nullable(),
  cashOverShortAccountId: z.guid().nullable(),
  exchangeGainLossAccountId: z.guid().nullable(),
  grniAccountId: z.guid().nullable(),
  inventoryAdjustmentAccountId: z.guid().nullable(),
  openingBalanceEquityAccountId: z.guid().nullable(),
  landedCostClearingAccountId: z.guid().nullable(),
  retainedEarningsAccountId: z.guid().nullable(),
  notesReceivableAccountId: z.guid().nullable(),
  employeeAdvancesAccountId: z.guid().nullable(),
  salariesExpenseAccountId: z.guid().nullable(),
  salariesPayableAccountId: z.guid().nullable(),
  /** Migration 0135: revenue before discounts; discounts debited to salesDiscountAccountId. */
  showDiscountsGross: z.boolean(),
  salesDiscountAccountId: z.guid().nullable(),
  /** Migration 0143: purchase allowances / discounts earned (financial debit notes). */
  purchaseAllowancesAccountId: z.guid().nullable(),
  /** Migration 0157: reps' commissions — expense and payable. */
  commissionExpenseAccountId: z.guid().nullable().default(null),
  commissionsPayableAccountId: z.guid().nullable().default(null),
  /** Migration 0159: other income (44) — a van stock shortage charged above cost. */
  otherIncomeAccountId: z.guid().nullable().default(null),
  notesPayableAccountId: z.guid().nullable(),
  requireEntryApproval: z.boolean(),
  reviewAutoEntries: z.boolean(),
  defaultBankAccountId: z.guid().nullable(),
  vatOutputAccountId: z.guid().nullable(),
  vatInputAccountId: z.guid().nullable(),
  tableTaxOutputAccountId: z.guid().nullable(),
  tableTaxInputAccountId: z.guid().nullable(),
  withholdingPayableAccountId: z.guid().nullable(),
  withholdingReceivableAccountId: z.guid().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type AccountingSettingsDto = z.infer<typeof accountingSettingsSchema>;

export const updateAccountingSettingsSchema = z.object({
  accountsReceivableAccountId: z.guid().nullable().optional(),
  inventoryAccountId: z.guid().nullable().optional(),
  cogsAccountId: z.guid().nullable().optional(),
  salesReturnsContraAccountId: z.guid().nullable().optional(),
  revenueAccountId: z.guid().nullable().optional(),
  accountsPayableAccountId: z.guid().nullable().optional(),
  purchaseExpenseAccountId: z.guid().nullable().optional(),
  cashAccountId: z.guid().nullable().optional(),
  cashOverShortAccountId: z.guid().nullable().optional(),
  exchangeGainLossAccountId: z.guid().nullable().optional(),
  grniAccountId: z.guid().nullable().optional(),
  inventoryAdjustmentAccountId: z.guid().nullable().optional(),
  openingBalanceEquityAccountId: z.guid().nullable().optional(),
  landedCostClearingAccountId: z.guid().nullable().optional(),
  retainedEarningsAccountId: z.guid().nullable().optional(),
  notesReceivableAccountId: z.guid().nullable().optional(),
  employeeAdvancesAccountId: z.guid().nullable().optional(),
  salariesExpenseAccountId: z.guid().nullable().optional(),
  salariesPayableAccountId: z.guid().nullable().optional(),
  showDiscountsGross: z.boolean().optional(),
  salesDiscountAccountId: z.guid().nullable().optional(),
  purchaseAllowancesAccountId: z.guid().nullable().optional(),
  commissionExpenseAccountId: z.guid().nullable().optional(),
  commissionsPayableAccountId: z.guid().nullable().optional(),
  otherIncomeAccountId: z.guid().nullable().optional(),
  notesPayableAccountId: z.guid().nullable().optional(),
  requireEntryApproval: z.boolean().optional(),
  reviewAutoEntries: z.boolean().optional(),
  defaultBankAccountId: z.guid().nullable().optional(),
  vatOutputAccountId: z.guid().nullable().optional(),
  vatInputAccountId: z.guid().nullable().optional(),
  tableTaxOutputAccountId: z.guid().nullable().optional(),
  tableTaxInputAccountId: z.guid().nullable().optional(),
  withholdingPayableAccountId: z.guid().nullable().optional(),
  withholdingReceivableAccountId: z.guid().nullable().optional(),
});
export type UpdateAccountingSettingsDto = z.infer<typeof updateAccountingSettingsSchema>;
