import { z } from 'zod';
import { documentPageQuerySchema } from '../common/paging.contract';

/**
 * Reps' commissions (migration 0157, owner's decisions 2026-11-29): plans (fixed % or tiers on the
 * monthly target's achievement), monthly targets, the monthly commission sheet, and paying it
 * (payroll for reps who are employees while HR is on, a treasury otherwise).
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** 'YYYY-MM'. */
export const commissionMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const minorUnits = z.string().regex(/^-?\d+$/);
const positiveMinorUnits = z.string().regex(/^\d+$/).refine((v) => BigInt(v) > 0n, { message: 'Must be more than zero' });
const rate = z.number().min(0).max(100).multipleOf(0.001);

/** invoiced: posted invoices net of tax − credit notes; collected: receipts allocated to the rep's invoices (pre-tax share). */
export const commissionBasisSchema = z.enum(['invoiced', 'collected']);
export type CommissionBasisDto = z.infer<typeof commissionBasisSchema>;
export const commissionPlanKindSchema = z.enum(['fixed', 'tiered']);
export type CommissionPlanKindDto = z.infer<typeof commissionPlanKindSchema>;

export const commissionTierSchema = z.object({
  /** Achievement of the month's target (%) from which this rate applies. */
  fromPercent: z.number().min(0).max(10000).multipleOf(0.01),
  rate,
});
export type CommissionTierDto = z.infer<typeof commissionTierSchema>;

export const commissionPlanSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  basis: commissionBasisSchema,
  kind: commissionPlanKindSchema,
  /** Fixed plans. */
  rate: z.number().nullable(),
  /** Tiered plans, sorted by fromPercent. */
  tiers: z.array(commissionTierSchema),
  isActive: z.boolean(),
  /** Reps on this plan. */
  repCount: z.number().int(),
});
export type CommissionPlanDto = z.infer<typeof commissionPlanSchema>;

export const saveCommissionPlanSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    basis: commissionBasisSchema,
    kind: commissionPlanKindSchema,
    rate: rate.nullable().optional(),
    tiers: z.array(commissionTierSchema).max(20).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => v.kind !== 'fixed' || v.rate != null, { message: 'A fixed plan needs its rate', path: ['rate'] })
  .refine((v) => v.kind !== 'tiered' || (v.tiers?.length ?? 0) > 0, { message: 'A tiered plan needs at least one tier', path: ['tiers'] });
export type SaveCommissionPlanDto = z.infer<typeof saveCommissionPlanSchema>;

// ── monthly targets ────────────────────────────────────────────────────────

export const repTargetRowSchema = z.object({
  salesRepId: z.string().uuid(),
  salesRepCode: z.string(),
  salesRepName: z.string(),
  isActive: z.boolean(),
  planName: z.string().nullable(),
  /** null = no target set for the month. */
  targetMinorUnits: z.string().nullable(),
});
export type RepTargetRowDto = z.infer<typeof repTargetRowSchema>;

export const repTargetsSchema = z.object({
  month: commissionMonthSchema,
  currency: z.string(),
  rows: z.array(repTargetRowSchema),
});
export type RepTargetsDto = z.infer<typeof repTargetsSchema>;

export const saveRepTargetsSchema = z.object({
  month: commissionMonthSchema,
  /** Each rep's target; null removes it. Reps left out are unchanged. */
  targets: z.array(z.object({ salesRepId: z.string().uuid(), targetMinorUnits: positiveMinorUnits.nullable() })).max(2000),
});
export type SaveRepTargetsDto = z.infer<typeof saveRepTargetsSchema>;

export const copyRepTargetsSchema = z.object({ fromMonth: commissionMonthSchema, toMonth: commissionMonthSchema });
export type CopyRepTargetsDto = z.infer<typeof copyRepTargetsSchema>;

// ── the commission sheet ───────────────────────────────────────────────────

export const commissionSheetStatusSchema = z.enum(['draft', 'approved', 'voided']);
export type CommissionSheetStatusDto = z.infer<typeof commissionSheetStatusSchema>;
export const commissionWarningSchema = z.enum(['NO_TARGET', 'NEGATIVE_BASE', 'BELOW_FIRST_TIER']);
export type CommissionWarningDto = z.infer<typeof commissionWarningSchema>;
export const commissionSettlementSchema = z.enum(['payroll', 'treasury']);
export type CommissionSettlementDto = z.infer<typeof commissionSettlementSchema>;

export const commissionSheetLineSchema = z.object({
  id: z.string().uuid(),
  salesRepId: z.string().uuid(),
  salesRepCode: z.string(),
  salesRepName: z.string(),
  employeeId: z.string().uuid().nullable(),
  employeeName: z.string().nullable(),
  planName: z.string(),
  basis: commissionBasisSchema,
  kind: commissionPlanKindSchema,
  /** What the rate applies to (minor units; negative when returns beat sales). */
  baseMinorUnits: minorUnits,
  documentCount: z.number().int(),
  targetMinorUnits: z.string().nullable(),
  achievementPercent: z.number().nullable(),
  rate: z.number(),
  computedMinorUnits: z.string(),
  adjustmentMinorUnits: minorUnits,
  adjustmentNote: z.string().nullable(),
  commissionMinorUnits: z.string(),
  warnings: z.array(commissionWarningSchema),
  /** Set at approval. */
  settlement: commissionSettlementSchema.nullable(),
  /** Payroll lines: taken into a posted payroll run; treasury lines: paid. */
  settled: z.boolean(),
  /** Treasury lines: the payment number. Payroll lines: the payroll run number once taken. */
  settledBy: z.string().nullable(),
});
export type CommissionSheetLineDto = z.infer<typeof commissionSheetLineSchema>;

export const commissionPaymentSchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  date: z.string(),
  treasuryName: z.string(),
  amountMinorUnits: z.string(),
  lineCount: z.number().int(),
  status: z.enum(['posted', 'voided']),
  voidDate: z.string().nullable(),
  voidReason: z.string().nullable(),
});
export type CommissionPaymentDto = z.infer<typeof commissionPaymentSchema>;

export const commissionSheetSummarySchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  month: commissionMonthSchema,
  status: commissionSheetStatusSchema,
  currency: z.string(),
  repCount: z.number().int(),
  totalMinorUnits: z.string(),
  /** Paid from a treasury or taken by payroll. */
  settledMinorUnits: z.string(),
  createdAt: z.string(),
});
export type CommissionSheetSummaryDto = z.infer<typeof commissionSheetSummarySchema>;

export const commissionSheetSchema = commissionSheetSummarySchema.extend({
  notes: z.string().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: z.string().nullable(),
  voidDate: z.string().nullable(),
  voidReason: z.string().nullable(),
  lines: z.array(commissionSheetLineSchema),
  payments: z.array(commissionPaymentSchema),
});
export type CommissionSheetDto = z.infer<typeof commissionSheetSchema>;

export const createCommissionSheetSchema = z.object({
  month: commissionMonthSchema,
  notes: z.string().trim().max(500).nullable().optional(),
});
export type CreateCommissionSheetDto = z.infer<typeof createCommissionSheetSchema>;

export const adjustCommissionLineSchema = z
  .object({
    /** Added to the computed commission (negative lowers it); the total never goes below zero. */
    adjustmentMinorUnits: minorUnits,
    adjustmentNote: z.string().trim().max(300).nullable().optional(),
  })
  .refine((v) => BigInt(v.adjustmentMinorUnits) === 0n || !!v.adjustmentNote?.trim(), {
    message: 'Say why the commission is adjusted',
    path: ['adjustmentNote'],
  });
export type AdjustCommissionLineDto = z.infer<typeof adjustCommissionLineSchema>;

/**
 * The sheets list: a year and / or a status; with `limit` / `offset` a server page (gap #59) — status tab, month
 * range (fromDate / toDate on the sheet's month), a rep (sheets with a line for him), search by number / month.
 */
export const commissionSheetQuerySchema = documentPageQuerySchema.extend({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  status: commissionSheetStatusSchema.optional(),
  salesRepId: z.string().uuid().optional(),
});
export type CommissionSheetQueryDto = z.infer<typeof commissionSheetQuerySchema>;

export const payCommissionsSchema = z.object({
  treasuryId: z.string().uuid(),
  date: isoDate,
  /** Treasury lines to pay; all unpaid ones when left out. */
  lineIds: z.array(z.string().uuid()).max(2000).optional(),
});
export type PayCommissionsDto = z.infer<typeof payCommissionsSchema>;

export const voidCommissionSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  date: isoDate.nullable().optional(),
});
export type VoidCommissionDto = z.infer<typeof voidCommissionSchema>;

/** One document counted in a rep's base (the drill-down behind a sheet line). */
export const commissionDocumentSchema = z.object({
  kind: z.enum(['invoice', 'credit_note', 'receipt']),
  id: z.string().uuid(),
  number: z.string(),
  date: z.string(),
  customerName: z.string(),
  /** The amount counted (pre-tax; negative for a credit note). */
  baseMinorUnits: minorUnits,
  /** Receipts: the invoice it was allocated to. */
  invoiceNumber: z.string().nullable(),
});
export type CommissionDocumentDto = z.infer<typeof commissionDocumentSchema>;
