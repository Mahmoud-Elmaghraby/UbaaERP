import { z } from 'zod';

/** A lot / serial taken out on a return line, in the line's unit (gap #72, migration 0153). */
export const returnLotSchema = z.object({
  lotNumber: z.string().trim().min(1).max(100),
  quantity: z.number().positive(),
});
export type ReturnLotDto = z.infer<typeof returnLotSchema>;

export const purchaseReturnStatusSchema = z.enum(['draft', 'confirmed', 'cancelled']);
export type PurchaseReturnStatusDto = z.infer<typeof purchaseReturnStatusSchema>;

export const purchaseReturnLineSchema = z.object({
  id: z.string().uuid(),
  purchaseReturnId: z.string().uuid(),
  goodsReceiptLineId: z.string().uuid(),
  productVariantId: z.string().uuid(),
  unitOfMeasureId: z.string().uuid().nullable().default(null),
  unitFactor: z.number().positive().default(1),
  quantityReturned: z.number().positive(),
  reason: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
  /** Migration 0153: lots / serials picked; empty = Inventory picked (the receipt's own lots first, then FEFO). */
  lots: z.array(returnLotSchema).default([]),
});
export type PurchaseReturnLineDto = z.infer<typeof purchaseReturnLineSchema>;

export const purchaseReturnSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.string().uuid().nullable().optional(),
  id: z.string().uuid(),
  returnNumber: z.string().min(1),
  /** Migration 0153 (gap #72): set only when every line comes from this one receipt. */
  goodsReceiptId: z.string().uuid().nullable(),
  supplierId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  /** The invoice the return was made from, if any. */
  sourcePurchaseInvoiceId: z.string().uuid().nullable().optional(),
  /** Migration 0154 (gap #88): sellable stock or the warehouse's damaged location. */
  sourceLocation: z.enum(['stock', 'damaged']).default('stock'),
  status: purchaseReturnStatusSchema,
  returnDate: z.string().nullable(),
  notes: z.string().nullable(),
  customFields: z.record(z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  /** Paged list only (gap #59): the receipt, the supplier and the value of the return's debit note (if issued). */
  receiptNumber: z.string().optional(),
  supplierName: z.string().optional(),
  currency: z.string().nullable().optional(),
  totalMinorUnits: z.string().nullable().optional(),
});
export type PurchaseReturnDto = z.infer<typeof purchaseReturnSchema>;

export const purchaseReturnWithLinesSchema = purchaseReturnSchema.extend({
  lines: z.array(purchaseReturnLineSchema),
});
export type PurchaseReturnWithLinesDto = z.infer<typeof purchaseReturnWithLinesSchema>;

/** One item going back, as typed (gap #72): the server spreads it over the receipts it can come from. */
export const createPurchaseReturnLineSchema = z.object({
  productVariantId: z.string().uuid(),
  /** The unit typed in (carton…); omitted / null = the item's base unit. */
  unitOfMeasureId: z.string().uuid().nullable().optional(),
  quantity: z.number().positive(),
  reason: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  /** Lots / serials to send back (line unit); required for serial-tracked items, optional otherwise. */
  lots: z.array(returnLotSchema).max(1000).optional(),
});
export type CreatePurchaseReturnLineDto = z.infer<typeof createPurchaseReturnLineSchema>;

/**
 * A purchase return (gap #72): give the supplier + warehouse, or a posted invoice (its goods only), or a confirmed
 * receipt (its goods only). The same body edits a draft (PATCH).
 */
export const createPurchaseReturnSchema = z.object({
  supplierId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  sourcePurchaseInvoiceId: z.string().uuid().optional(),
  goodsReceiptId: z.string().uuid().optional(),
  /** Gap #88: where in the warehouse the goods leave from — sellable stock (default) or the damaged location. */
  sourceLocation: z.enum(['stock', 'damaged']).optional(),
  lines: z.array(createPurchaseReturnLineSchema).min(1),
  returnDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
});
export type CreatePurchaseReturnDto = z.infer<typeof createPurchaseReturnSchema>;

export const updatePurchaseReturnSchema = createPurchaseReturnSchema;
export type UpdatePurchaseReturnDto = CreatePurchaseReturnDto;

/** GET /purchase-returns/returnable — what can still go back, per item, from the same sources a return draws on. */
export const purchaseReturnableQuerySchema = z.object({
  supplierId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  sourcePurchaseInvoiceId: z.string().uuid().optional(),
  goodsReceiptId: z.string().uuid().optional(),
});
export type PurchaseReturnableQueryDto = z.infer<typeof purchaseReturnableQuerySchema>;

export const purchaseReturnableItemSchema = z.object({
  productVariantId: z.string().uuid(),
  /** Base units received from those receipts, and still returnable (received − confirmed returns). */
  receivedBase: z.number(),
  returnableBase: z.number(),
});
export type PurchaseReturnableItemDto = z.infer<typeof purchaseReturnableItemSchema>;
