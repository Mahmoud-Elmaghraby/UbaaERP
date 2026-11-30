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
  id: z.string().uuid(),
  accountsReceivableAccountId: z.string().uuid().nullable(),
  inventoryAccountId: z.string().uuid().nullable(),
  cogsAccountId: z.string().uuid().nullable(),
  salesReturnsContraAccountId: z.string().uuid().nullable(),
  revenueAccountId: z.string().uuid().nullable(),
  accountsPayableAccountId: z.string().uuid().nullable(),
  purchaseExpenseAccountId: z.string().uuid().nullable(),
  cashAccountId: z.string().uuid().nullable(),
  cashOverShortAccountId: z.string().uuid().nullable(),
  exchangeGainLossAccountId: z.string().uuid().nullable(),
  grniAccountId: z.string().uuid().nullable(),
  inventoryAdjustmentAccountId: z.string().uuid().nullable(),
  openingBalanceEquityAccountId: z.string().uuid().nullable(),
  landedCostClearingAccountId: z.string().uuid().nullable(),
  retainedEarningsAccountId: z.string().uuid().nullable(),
  notesReceivableAccountId: z.string().uuid().nullable(),
  employeeAdvancesAccountId: z.string().uuid().nullable(),
  salariesExpenseAccountId: z.string().uuid().nullable(),
  salariesPayableAccountId: z.string().uuid().nullable(),
  /** Migration 0135: revenue before discounts; discounts debited to salesDiscountAccountId. */
  showDiscountsGross: z.boolean(),
  salesDiscountAccountId: z.string().uuid().nullable(),
  /** Migration 0143: purchase allowances / discounts earned (financial debit notes). */
  purchaseAllowancesAccountId: z.string().uuid().nullable(),
  /** Migration 0157: reps' commissions — expense and payable. */
  commissionExpenseAccountId: z.string().uuid().nullable().default(null),
  commissionsPayableAccountId: z.string().uuid().nullable().default(null),
  /** Migration 0159: other income (44) — a van stock shortage charged above cost. */
  otherIncomeAccountId: z.string().uuid().nullable().default(null),
  notesPayableAccountId: z.string().uuid().nullable(),
  requireEntryApproval: z.boolean(),
  reviewAutoEntries: z.boolean(),
  defaultBankAccountId: z.string().uuid().nullable(),
  vatOutputAccountId: z.string().uuid().nullable(),
  vatInputAccountId: z.string().uuid().nullable(),
  tableTaxOutputAccountId: z.string().uuid().nullable(),
  tableTaxInputAccountId: z.string().uuid().nullable(),
  withholdingPayableAccountId: z.string().uuid().nullable(),
  withholdingReceivableAccountId: z.string().uuid().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type AccountingSettingsDto = z.infer<typeof accountingSettingsSchema>;

export const updateAccountingSettingsSchema = z.object({
  accountsReceivableAccountId: z.string().uuid().nullable().optional(),
  inventoryAccountId: z.string().uuid().nullable().optional(),
  cogsAccountId: z.string().uuid().nullable().optional(),
  salesReturnsContraAccountId: z.string().uuid().nullable().optional(),
  revenueAccountId: z.string().uuid().nullable().optional(),
  accountsPayableAccountId: z.string().uuid().nullable().optional(),
  purchaseExpenseAccountId: z.string().uuid().nullable().optional(),
  cashAccountId: z.string().uuid().nullable().optional(),
  cashOverShortAccountId: z.string().uuid().nullable().optional(),
  exchangeGainLossAccountId: z.string().uuid().nullable().optional(),
  grniAccountId: z.string().uuid().nullable().optional(),
  inventoryAdjustmentAccountId: z.string().uuid().nullable().optional(),
  openingBalanceEquityAccountId: z.string().uuid().nullable().optional(),
  landedCostClearingAccountId: z.string().uuid().nullable().optional(),
  retainedEarningsAccountId: z.string().uuid().nullable().optional(),
  notesReceivableAccountId: z.string().uuid().nullable().optional(),
  employeeAdvancesAccountId: z.string().uuid().nullable().optional(),
  salariesExpenseAccountId: z.string().uuid().nullable().optional(),
  salariesPayableAccountId: z.string().uuid().nullable().optional(),
  showDiscountsGross: z.boolean().optional(),
  salesDiscountAccountId: z.string().uuid().nullable().optional(),
  purchaseAllowancesAccountId: z.string().uuid().nullable().optional(),
  commissionExpenseAccountId: z.string().uuid().nullable().optional(),
  commissionsPayableAccountId: z.string().uuid().nullable().optional(),
  otherIncomeAccountId: z.string().uuid().nullable().optional(),
  notesPayableAccountId: z.string().uuid().nullable().optional(),
  requireEntryApproval: z.boolean().optional(),
  reviewAutoEntries: z.boolean().optional(),
  defaultBankAccountId: z.string().uuid().nullable().optional(),
  vatOutputAccountId: z.string().uuid().nullable().optional(),
  vatInputAccountId: z.string().uuid().nullable().optional(),
  tableTaxOutputAccountId: z.string().uuid().nullable().optional(),
  tableTaxInputAccountId: z.string().uuid().nullable().optional(),
  withholdingPayableAccountId: z.string().uuid().nullable().optional(),
  withholdingReceivableAccountId: z.string().uuid().nullable().optional(),
});
export type UpdateAccountingSettingsDto = z.infer<typeof updateAccountingSettingsSchema>;
