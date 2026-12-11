import { z } from 'zod';
import { moneySchema } from './money.contract';
import { documentPageQuerySchema } from '../common/paging.contract';
import { paymentVoidSchema, voidPaymentSchema } from '../sales/payment-received.contract';

export const landedCostAllocationMethodSchema = z.enum(['by_quantity', 'by_value']);
export type LandedCostAllocationMethodDto = z.infer<typeof landedCostAllocationMethodSchema>;

export const landedCostAllocationSchema = z.object({
  id: z.string().uuid(),
  landedCostId: z.string().uuid(),
  stockMovementId: z.string().uuid(),
  productVariantId: z.string().uuid(),
  locationId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  allocatedAmount: moneySchema,
  /** Part of allocatedAmount for goods already sold — charged to cost of goods sold. */
  expensedAmount: moneySchema,
  resultingAverageCost: moneySchema,
  createdAt: z.coerce.date(),
});
export type LandedCostAllocationDto = z.infer<typeof landedCostAllocationSchema>;

export const landedCostSchema = z.object({
  id: z.string().uuid(),
  totalCost: moneySchema,
  allocationMethod: landedCostAllocationMethodSchema,
  referenceType: z.string().nullable(),
  referenceId: z.string().nullable(),
  notes: z.string().nullable(),
  createdBy: z.string().uuid().nullable(),
  createdAt: z.coerce.date(),
  allocations: z.array(landedCostAllocationSchema),
  /** Migration 0169: the freight / customs bill line it comes from (Accounting credits that line's account). */
  sourcePurchaseInvoiceLineId: z.string().uuid().nullable().default(null),
  /** The bill of that line, for the link back (null when not linked). */
  sourceInvoice: z.object({ id: z.string().uuid(), invoiceNumber: z.string() }).nullable().default(null),
  /** Migration 0169: set once voided (the value reversed). */
  voided: paymentVoidSchema.nullable().default(null),
});
export type LandedCostDto = z.infer<typeof landedCostSchema>;

/**
 * The landed costs list (gap #59): with `limit`/`offset` one page. A landed cost has no status: the tabs are the
 * allocation method (`status` = by_value / by_quantity); date, search (notes / reference), totals of the cost.
 */
export const landedCostQuerySchema = documentPageQuerySchema.extend({
  status: landedCostAllocationMethodSchema.optional(),
});
export type LandedCostQueryDto = z.infer<typeof landedCostQuerySchema>;

export const applyLandedCostSchema = z.object({
  totalCost: moneySchema,
  allocationMethod: landedCostAllocationMethodSchema,
  stockMovementIds: z.array(z.string().uuid()).min(1),
  referenceType: z.string().nullable().optional(),
  referenceId: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  /** A posted service line of the freight / customs bill; the total can't exceed what is left of its net. */
  sourcePurchaseInvoiceLineId: z.string().uuid().nullable().optional(),
});
export type ApplyLandedCostDto = z.infer<typeof applyLandedCostSchema>;

/** Void a landed cost (migration 0169): the reason, and the date (default today). */
export const voidLandedCostSchema = voidPaymentSchema;
export type VoidLandedCostDto = z.infer<typeof voidLandedCostSchema>;

/** A posted bill's service line, offered as a landed cost source: its net and what linked costs already took. */
export const landedCostSourceLineSchema = z.object({
  purchaseInvoiceLineId: z.string().uuid(),
  purchaseInvoiceId: z.string().uuid(),
  invoiceNumber: z.string(),
  productVariantId: z.string().uuid(),
  netAmount: moneySchema,
  usedAmount: moneySchema,
  remainingAmount: moneySchema,
});
export type LandedCostSourceLineDto = z.infer<typeof landedCostSourceLineSchema>;
