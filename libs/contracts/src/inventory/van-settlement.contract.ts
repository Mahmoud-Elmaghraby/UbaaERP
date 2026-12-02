import { z } from 'zod';
import { documentPageQuerySchema } from '../common/paging.contract';

/**
 * Migration 0159: the rep's van settlement (تسوية المندوب, VS-). Money is in minor units of the company
 * currency (strings, signed where a difference can go either way); quantities are base-unit numbers.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoMonth = z.string().regex(/^\d{4}-\d{2}$/);
const minor = z.string().regex(/^-?\d+$/);
const nonNegativeMinor = z.string().regex(/^\d+$/);

export const vanSettlementStatusSchema = z.enum(['draft', 'approved', 'voided']);
export type VanSettlementStatusDto = z.infer<typeof vanSettlementStatusSchema>;

/** Who bears a shortage: a loan on the rep (needs an employee link), an expense, or cash paid in now. */
export const vanShortageTreatmentSchema = z.enum(['rep', 'expense', 'paid']);
export type VanShortageTreatmentDto = z.infer<typeof vanShortageTreatmentSchema>;

export const vanSettlementSummarySchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  status: vanSettlementStatusSchema,
  settlementDate: z.string(),
  vanWarehouseId: z.string().uuid(),
  vanName: z.string(),
  salesRepId: z.string().uuid(),
  salesRepName: z.string(),
  cashExpectedMinorUnits: minor,
  cashCountedMinorUnits: minor.nullable(),
  stockShortageCostMinorUnits: minor,
  stockSurplusCostMinorUnits: minor,
  loanMinorUnits: minor,
  createdAt: z.string(),
});
export type VanSettlementSummaryDto = z.infer<typeof vanSettlementSummarySchema>;

export const vanSettlementLineSchema = z.object({
  id: z.string().uuid(),
  productVariantId: z.string().uuid(),
  locationId: z.string().uuid(),
  /** The van's damaged / expired location (gap #88). */
  isDamagedLocation: z.boolean(),
  lotNumber: z.string().nullable(),
  expiryDate: z.string().nullable(),
  opening: z.number(),
  loaded: z.number(),
  returned: z.number(),
  sold: z.number(),
  transferredOut: z.number(),
  /** Signed: adjustments and counts in the period. */
  adjusted: z.number(),
  expected: z.number(),
  counted: z.number().nullable(),
  unload: z.number(),
  /** At approval: the difference's value at cost (signed, − = shortage) and what the rep was charged. */
  differenceCostMinorUnits: minor.nullable(),
  differenceChargeMinorUnits: minor.nullable(),
  addedByHand: z.boolean(),
});
export type VanSettlementLineDto = z.infer<typeof vanSettlementLineSchema>;

export const vanSettlementChequeSchema = z.object({
  paymentReceivedId: z.string().uuid(),
  paymentNumber: z.string(),
  customerName: z.string(),
  chequeNumber: z.string().nullable(),
  chequeBank: z.string().nullable(),
  dueDate: z.string().nullable(),
  chequeStatus: z.string().nullable(),
  amountMinorUnits: minor,
  handedOver: z.boolean(),
});
export type VanSettlementChequeDto = z.infer<typeof vanSettlementChequeSchema>;

/** Review only: the period's credit sales per customer and the returns into the van. */
export const vanSettlementReviewSchema = z.object({
  creditByCustomer: z.array(
    z.object({
      customerId: z.string().uuid(),
      customerName: z.string(),
      invoiceCount: z.number(),
      totalMinorUnits: minor,
      unpaidMinorUnits: minor,
    }),
  ),
  returns: z.array(
    z.object({ id: z.string().uuid(), number: z.string(), date: z.string().nullable(), customerName: z.string() }),
  ),
});
export type VanSettlementReviewDto = z.infer<typeof vanSettlementReviewSchema>;

export const vanSettlementSchema = vanSettlementSummarySchema.extend({
  branchId: z.string().uuid().nullable(),
  currency: z.string(),
  periodFrom: z.string().nullable(),
  countAt: z.string(),
  /** The rep's employee (null = an outside agent: a shortage can't become a loan). */
  employeeId: z.string().uuid().nullable(),
  employeeName: z.string().nullable(),
  /** The rep's own box (his user's personal default treasury); null = no cash part. */
  cashTreasuryId: z.string().uuid().nullable(),
  cashTreasuryName: z.string().nullable(),
  cashOpeningMinorUnits: minor,
  cashCollectionsMinorUnits: minor,
  cashExpensesMinorUnits: minor,
  cashHandedOverMinorUnits: minor,
  cashOtherMinorUnits: minor,
  handOverMinorUnits: minor,
  handOverTreasuryId: z.string().uuid().nullable(),
  handOverTreasuryName: z.string().nullable(),
  /** Suggested for approval: the default cash box of the van's branch. */
  suggestedHandOverTreasuryId: z.string().uuid().nullable(),
  cashTreatment: vanShortageTreatmentSchema.nullable(),
  stockTreatment: vanShortageTreatmentSchema.nullable(),
  stockPriceBasis: z.enum(['cost', 'selling']).nullable(),
  stockShortageChargeMinorUnits: minor,
  loanId: z.string().uuid().nullable(),
  loanNumber: z.string().nullable(),
  loanInstallments: z.number().nullable(),
  loanFirstMonth: z.string().nullable(),
  unloadTransferId: z.string().uuid().nullable(),
  unloadTransferNumber: z.string().nullable(),
  unloadDamagedTransferId: z.string().uuid().nullable(),
  unloadDamagedTransferNumber: z.string().nullable(),
  /** Company setting «unload every day»: everything counted is unloaded. */
  unloadDaily: z.boolean(),
  notes: z.string().nullable(),
  createdByName: z.string().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: z.string().nullable(),
  voidDate: z.string().nullable(),
  voidReason: z.string().nullable(),
  lines: z.array(vanSettlementLineSchema),
  cheques: z.array(vanSettlementChequeSchema),
});
export type VanSettlementDto = z.infer<typeof vanSettlementSchema>;

/**
 * With `limit` / `offset`: one page of the filtered list (gap #59) — status tab, van, rep, settlement date, branch,
 * search by number / van / rep. Without: the plain list.
 */
export const vanSettlementQuerySchema = documentPageQuerySchema.extend({
  status: vanSettlementStatusSchema.optional(),
  vanWarehouseId: z.string().uuid().optional(),
  salesRepId: z.string().uuid().optional(),
});
export type VanSettlementQueryDto = z.infer<typeof vanSettlementQuerySchema>;

export const createVanSettlementSchema = z.object({
  /** Staff only: the van to settle. A rep always settles his own van. */
  vanWarehouseId: z.string().uuid().optional(),
  notes: z.string().max(1000).nullable().optional(),
});
export type CreateVanSettlementDto = z.infer<typeof createVanSettlementSchema>;

/** The count: quantities per line (by id), lines found on the van that the list lacked, the cash and the cheques. */
export const updateVanSettlementCountSchema = z.object({
  lines: z
    .array(
      z.object({
        id: z.string().uuid(),
        counted: z.number().min(0).nullable().optional(),
        unload: z.number().min(0).optional(),
      }),
    )
    .max(5000)
    .optional(),
  addLines: z
    .array(
      z.object({
        productVariantId: z.string().uuid(),
        damaged: z.boolean().optional(),
        lotNumber: z.string().max(100).nullable().optional(),
        expiryDate: isoDate.nullable().optional(),
        counted: z.number().min(0),
      }),
    )
    .max(500)
    .optional(),
  removeLineIds: z.array(z.string().uuid()).max(500).optional(),
  cashCountedMinorUnits: nonNegativeMinor.nullable().optional(),
  handOverMinorUnits: nonNegativeMinor.optional(),
  chequesHandedOver: z.array(z.object({ paymentReceivedId: z.string().uuid(), handedOver: z.boolean() })).max(500).optional(),
  notes: z.string().max(1000).nullable().optional(),
});
export type UpdateVanSettlementCountDto = z.infer<typeof updateVanSettlementCountSchema>;

export const approveVanSettlementSchema = z.object({
  /** Where the cash handed over goes; defaults to the van branch's default cash box. */
  handOverTreasuryId: z.string().uuid().nullable().optional(),
  cashTreatment: vanShortageTreatmentSchema.optional(),
  stockTreatment: vanShortageTreatmentSchema.optional(),
  /** The loan for what the rep is charged: installments (default 1) from this month (default next month). */
  loanInstallments: z.number().int().min(1).max(120).optional(),
  loanFirstMonth: isoMonth.optional(),
});
export type ApproveVanSettlementDto = z.infer<typeof approveVanSettlementSchema>;

export const voidVanSettlementSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  date: isoDate.optional(),
});
export type VoidVanSettlementDto = z.infer<typeof voidVanSettlementSchema>;
