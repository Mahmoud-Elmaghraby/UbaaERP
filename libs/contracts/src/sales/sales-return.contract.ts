import { z } from 'zod';

export const salesReturnStatusSchema = z.enum(['draft', 'confirmed', 'cancelled']);
export type SalesReturnStatusDto = z.infer<typeof salesReturnStatusSchema>;

export const salesReturnLineSchema = z.object({
  id: z.string().uuid(),
  salesReturnId: z.string().uuid(),
  deliveryLineId: z.string().uuid(),
  productVariantId: z.string().uuid(),
  unitOfMeasureId: z.string().uuid().nullable().default(null),
  unitFactor: z.number().positive().default(1),
  quantityReturned: z.number().positive(),
  reason: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
  /** Migration 0154 (gap #88). */
  condition: z.enum(['sellable', 'damaged', 'expired']).default('sellable'),
  disposition: z.enum(['restock', 'quarantine', 'write_off']).default('restock'),
});
export type SalesReturnLineDto = z.infer<typeof salesReturnLineSchema>;

export const salesReturnSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.string().uuid().nullable().optional(),
  id: z.string().uuid(),
  returnNumber: z.string().min(1),
  deliveryId: z.string().uuid(),
  status: salesReturnStatusSchema,
  returnDate: z.string().nullable(),
  notes: z.string().nullable(),
  customFields: z.record(z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  /** Paged list only (gap #59): the delivery, the customer, and the value of the return's credit note (if issued). */
  deliveryNumber: z.string().optional(),
  customerName: z.string().optional(),
  currency: z.string().nullable().optional(),
  totalMinorUnits: z.string().nullable().optional(),
});
export type SalesReturnDto = z.infer<typeof salesReturnSchema>;

export const salesReturnWithLinesSchema = salesReturnSchema.extend({
  lines: z.array(salesReturnLineSchema),
});
export type SalesReturnWithLinesDto = z.infer<typeof salesReturnWithLinesSchema>;

/**
 * Confirm-action-only response shape — includes the auto-generated
 * sales credit note's id (see migration 0053). Not used by
 * list/getById/create, which return plain SalesReturnWithLinesDto.
 */
export const salesReturnConfirmationSchema = salesReturnWithLinesSchema.extend({
  creditNoteId: z.string().uuid(),
});
export type SalesReturnConfirmationDto = z.infer<typeof salesReturnConfirmationSchema>;

export const createSalesReturnLineSchema = z.object({
  deliveryLineId: z.string().uuid(),
  quantityReturned: z.number().positive(),
  /** Gap #88: omitted = sellable (back to stock). Damaged / expired: 'quarantine' (default, the damaged location) or 'write_off'. */
  condition: z.enum(['sellable', 'damaged', 'expired']).optional(),
  disposition: z.enum(['restock', 'quarantine', 'write_off']).optional(),
  reason: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});
export type CreateSalesReturnLineDto = z.infer<typeof createSalesReturnLineSchema>;

export const createSalesReturnSchema = z.object({
  deliveryId: z.string().uuid(),
  lines: z.array(createSalesReturnLineSchema).min(1),
  returnDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
});
export type CreateSalesReturnDto = z.infer<typeof createSalesReturnSchema>;
