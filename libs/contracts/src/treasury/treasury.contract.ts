import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { documentPageQuerySchema } from '../common/paging.contract';

/**
 * Treasury module (الخزائن): where money sits (cash boxes, banks, e-wallets),
 * expense / other-income / transfer vouchers, balances and statements.
 * Works without Accounting; with it, treasuries and expense/income items can
 * be linked to chart accounts and every movement is posted from events.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO date (YYYY-MM-DD)');
const currency = z.string().regex(/^[A-Z]{3}$/, 'currency must be a three-letter ISO 4217 code');
const nonNegativeMinor = z.string().regex(/^\d+$/, 'must be a non-negative integer string (minor units)');
const positiveMinor = z.string().regex(/^[1-9]\d*$/, 'must be a positive integer string (minor units)');

export const treasuryKindSchema = z.enum(['cash', 'bank', 'wallet', 'custody']);
export type TreasuryKindDto = z.infer<typeof treasuryKindSchema>;

export const treasurySchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  kind: treasuryKindSchema,
  currency: z.string(),
  bankName: z.string().nullable(),
  accountNumber: z.string().nullable(),
  iban: z.string().nullable(),
  chartOfAccountId: z.string().uuid().nullable(),
  /** The branch whose cash or bank this is (migration 0130). */
  branchId: z.string().uuid(),
  openingBalance: moneySchema,
  openingBalanceDate: isoDate.nullable(),
  isActive: z.boolean(),
  isDefault: z.boolean(),
  notes: z.string().nullable(),
  /** Current balance (opening balance + every movement up to today). */
  balance: moneySchema,
  /** Migration 0138 — custody (عهدة): the employee holding it and its controls. */
  employeeId: z.string().uuid().nullable().default(null),
  employeeName: z.string().nullable().default(null),
  custodyLimitMinorUnits: z.string().nullable().default(null),
  settlementDays: z.number().int().nullable().default(null),
  allowTopUp: z.boolean().default(false),
  costCenterId: z.string().uuid().nullable().default(null),
  /** Custody only: funded longer ago than settlementDays and still holding money. */
  custodyOverdue: z.boolean().default(false),
  /** Custody only: date of the last funding still unsettled (YYYY-MM-DD). */
  custodySince: isoDate.nullable().default(null),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type TreasuryDto = z.infer<typeof treasurySchema>;

export const treasuryLookupSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  kind: treasuryKindSchema,
  currency: z.string(),
  isDefault: z.boolean(),
  branchId: z.string().uuid(),
});
export type TreasuryLookupDto = z.infer<typeof treasuryLookupSchema>;

/**
 * GET /treasuries/lookup (migration 0155): what the signed-in user may do with each treasury of their
 * branches — receive money into it (gap #104) / pay money out of it — and whether it is their own default
 * box (gap #101). Forms offer only the treasuries usable for the document's direction.
 */
export const treasuryLookupItemSchema = treasuryLookupSchema.extend({
  canDeposit: z.boolean(),
  canWithdraw: z.boolean(),
  isMyDefault: z.boolean(),
});
export type TreasuryLookupItemDto = z.infer<typeof treasuryLookupItemSchema>;

/** GET /treasuries/transfer-targets (gap #102): every active treasury of the company a transfer may go to. */
export const treasuryTransferTargetSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  kind: treasuryKindSchema,
  currency: z.string(),
  branchName: z.string(),
});
export type TreasuryTransferTargetDto = z.infer<typeof treasuryTransferTargetSchema>;

export const createTreasurySchema = z.object({
  code: z.string().trim().min(1).max(30),
  name: z.string().trim().min(1).max(120),
  kind: treasuryKindSchema,
  currency,
  bankName: z.string().trim().max(120).nullable().optional(),
  accountNumber: z.string().trim().max(60).nullable().optional(),
  iban: z.string().trim().max(60).nullable().optional(),
  chartOfAccountId: z.string().uuid().nullable().optional(),
  /** Defaults to the main branch. */
  branchId: z.string().uuid().optional(),
  openingBalanceMinorUnits: nonNegativeMinor.optional(),
  openingBalanceDate: isoDate.nullable().optional(),
  isDefault: z.boolean().optional(),
  notes: z.string().nullable().optional(),
  /** Custody (عهدة) — required for kind 'custody'. */
  employeeId: z.string().uuid().nullable().optional(),
  custodyLimitMinorUnits: z.string().regex(/^\d+$/).nullable().optional(),
  settlementDays: z.number().int().min(1).max(365).nullable().optional(),
  allowTopUp: z.boolean().optional(),
  costCenterId: z.string().uuid().nullable().optional(),
});
export type CreateTreasuryDto = z.infer<typeof createTreasurySchema>;

/** Kind and currency are fixed once a treasury exists (its movements are in that currency). */
export const updateTreasurySchema = createTreasurySchema
  .omit({ kind: true, currency: true })
  .partial()
  .extend({ isActive: z.boolean().optional() });
export type UpdateTreasuryDto = z.infer<typeof updateTreasurySchema>;

// ── expense / income items ───────────────────────────────────────────────
export const treasuryCategoryKindSchema = z.enum(['expense', 'income']);
export type TreasuryCategoryKindDto = z.infer<typeof treasuryCategoryKindSchema>;

export const treasuryCategorySchema = z.object({
  id: z.string().uuid(),
  kind: treasuryCategoryKindSchema,
  name: z.string(),
  chartOfAccountId: z.string().uuid().nullable(),
  isActive: z.boolean(),
});
export type TreasuryCategoryDto = z.infer<typeof treasuryCategorySchema>;

/**
 * chartOfAccountId stays optional here because it depends on the tenant: while the Accounting
 * module is on, the API requires it on every active item (TREASURY_CATEGORY.ACCOUNT_REQUIRED) and
 * the item form marks it required; with Accounting off an item has no account.
 */
export const createTreasuryCategorySchema = z.object({
  kind: treasuryCategoryKindSchema,
  name: z.string().trim().min(1).max(120),
  chartOfAccountId: z.string().uuid().nullable().optional(),
});
export type CreateTreasuryCategoryDto = z.infer<typeof createTreasuryCategorySchema>;

export const updateTreasuryCategorySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  chartOfAccountId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().optional(),
});
export type UpdateTreasuryCategoryDto = z.infer<typeof updateTreasuryCategorySchema>;

// ── vouchers ─────────────────────────────────────────────────────────────
export const treasuryVoucherKindSchema = z.enum(['expense', 'income', 'transfer']);
export type TreasuryVoucherKindDto = z.infer<typeof treasuryVoucherKindSchema>;

export const treasuryVoucherSchema = z.object({
  id: z.string().uuid(),
  /** Migration 0130: the branch the voucher counts for. */
  branchId: z.string().uuid().nullable().optional(),
  voucherNumber: z.string(),
  kind: treasuryVoucherKindSchema,
  status: z.enum(['posted', 'cancelled']),
  voucherDate: isoDate,
  treasuryId: z.string().uuid(),
  treasuryName: z.string(),
  toTreasuryId: z.string().uuid().nullable(),
  toTreasuryName: z.string().nullable(),
  categoryId: z.string().uuid().nullable(),
  categoryName: z.string().nullable(),
  /** Migration 0138: cost centre of the expense / income (defaults to a custody's own). */
  costCenterId: z.string().uuid().nullable().default(null),
  amount: moneySchema,
  counterparty: z.string().nullable(),
  description: z.string().nullable(),
  reference: z.string().nullable(),
  createdAt: z.coerce.date(),
  cancelledAt: z.coerce.date().nullable(),
  cancelReason: z.string().nullable(),
});
export type TreasuryVoucherDto = z.infer<typeof treasuryVoucherSchema>;

export const createTreasuryVoucherSchema = z
  .object({
    kind: treasuryVoucherKindSchema,
    voucherDate: isoDate,
    /** Expense / transfer: paid from. Income: received into. */
    treasuryId: z.string().uuid(),
    toTreasuryId: z.string().uuid().nullable().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    /** Expense / income: the branch it is for (defaults to the treasury's branch). */
    branchId: z.string().uuid().nullable().optional(),
    /** Expense / income: cost centre (defaults to the custody treasury's own, migration 0138). */
    costCenterId: z.string().uuid().nullable().optional(),
    amountMinorUnits: positiveMinor,
    counterparty: z.string().trim().max(200).nullable().optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    reference: z.string().trim().max(100).nullable().optional(),
  })
  .refine((v) => (v.kind === 'transfer' ? Boolean(v.toTreasuryId) : Boolean(v.categoryId)), {
    message: 'A transfer needs a destination treasury; an expense or income needs an item.',
    path: ['kind'],
  });
export type CreateTreasuryVoucherDto = z.infer<typeof createTreasuryVoucherSchema>;

export const cancelTreasuryVoucherSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type CancelTreasuryVoucherDto = z.infer<typeof cancelTreasuryVoucherSchema>;

/**
 * With `limit` / `offset`: one page of the filtered list (gap #59, no silent cap) — tab (`status` = expense / income /
 * transfer for posted vouchers of that kind, or cancelled), treasury (either side), item, voucher date, branch, search
 * by number / counterparty / description / reference / item / treasury; totals of the whole result. Without: the plain list.
 */
export const treasuryVoucherQuerySchema = documentPageQuerySchema.extend({
  kind: treasuryVoucherKindSchema.optional(),
  categoryId: z.string().uuid().optional(),
  treasuryId: z.string().uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type TreasuryVoucherQueryDto = z.infer<typeof treasuryVoucherQuerySchema>;

// ── statement ────────────────────────────────────────────────────────────
export const treasuryMovementKindSchema = z.enum([
  'opening_balance',
  'payment_received',
  /** Migration 0141: a voided receipt / supplier payment, on its void date. */
  'payment_received_void',
  'supplier_payment_void',
  'supplier_payment',
  /** Migration 0156 (gap #46): a cheque collection / clearing undone. */
  'cheque_collection_reversed',
  'cheque_clearing_reversed',
  'pos_variance',
  'customer_refund',
  'marketplace_fees',
  'expense',
  'income',
  'transfer_in',
  'transfer_out',
  'employee_loan',
  'employee_loan_repayment',
  'payroll',
  /** Migration 0145: a voided loan payout / cash repayment / salary payment, on its void date. */
  'employee_loan_void',
  'employee_loan_repayment_void',
  'payroll_void',
  /** Migration 0132: a manual journal line naming the treasury. */
  'journal_entry',
  /** Migration 0157: reps' commissions paid from a treasury, and a voided payment. */
  'commission_payment',
  'commission_payment_void',
  /** Migration 0159: a van settlement's hand-over / cash difference, and its void. */
  'van_settlement',
  'van_settlement_void',
  // Migration 0161: fuel, maintenance or a renewal paid from a treasury, and its void.
  'fleet_cost',
  'fleet_cost_void',
]);
export type TreasuryMovementKindDto = z.infer<typeof treasuryMovementKindSchema>;

export const treasuryStatementRowSchema = z.object({
  date: isoDate,
  kind: treasuryMovementKindSchema,
  documentId: z.string().nullable(),
  number: z.string(),
  counterparty: z.string().nullable(),
  description: z.string().nullable(),
  moneyIn: moneySchema,
  moneyOut: moneySchema,
  balance: moneySchema,
});
export type TreasuryStatementRowDto = z.infer<typeof treasuryStatementRowSchema>;

export const treasuryStatementSchema = z.object({
  treasury: treasuryLookupSchema,
  from: isoDate.nullable(),
  to: isoDate.nullable(),
  openingBalance: moneySchema,
  rows: z.array(treasuryStatementRowSchema),
  totalIn: moneySchema,
  totalOut: moneySchema,
  closingBalance: moneySchema,
});
export type TreasuryStatementDto = z.infer<typeof treasuryStatementSchema>;

export const treasuryStatementQuerySchema = z.object({ from: isoDate.optional(), to: isoDate.optional() });
export type TreasuryStatementQueryDto = z.infer<typeof treasuryStatementQuerySchema>;
