import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { createDiscountableSchema, discountableSchema } from '../common/discount.contract';

export const purchaseOrderStatusSchema = z.enum([
  'draft',
  'confirmed',
  'partially_received',
  'fully_received',
  'cancelled',
]);
export type PurchaseOrderStatusDto = z.infer<typeof purchaseOrderStatusSchema>;

export const purchaseOrderLineSchema = z.object({
  id: z.string().uuid(),
  purchaseOrderId: z.string().uuid(),
  productVariantId: z.string().uuid(),
  unitOfMeasureId: z.string().uuid().nullable().default(null),
  unitFactor: z.number().positive().default(1),
  quantity: z.number().positive(),
  unitPrice: moneySchema,
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
})
  /** Migration 0151 (gap #71): the line's own discount. */
  .merge(discountableSchema);
export type PurchaseOrderLineDto = z.infer<typeof purchaseOrderLineSchema>;

export const purchaseOrderSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.string().uuid().nullable().optional(),
  id: z.string().uuid(),
  poNumber: z.string().min(1),
  supplierId: z.string().uuid(),
  sourceQuotationId: z.string().uuid().nullable(),
  status: purchaseOrderStatusSchema,
  expectedDeliveryDate: z.string().nullable(),
  notes: z.string().nullable(),
  customFields: z.record(z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  /** Paged list only (gap #59). */
  supplierName: z.string().optional(),
  /** Migration 0151: the lines' currency (needed for a document-level fixed discount). */
  currency: z.string().nullable().optional(),
})
  /** Migration 0151 (gap #71): the document-level discount, on the sum of the lines' nets. */
  .merge(discountableSchema.partial());
export type PurchaseOrderDto = z.infer<typeof purchaseOrderSchema>;

export const purchaseOrderWithLinesSchema = purchaseOrderSchema.extend({
  lines: z.array(purchaseOrderLineSchema),
  /** Σ line nets (line discounts applied), before the document discount (gap #71). */
  subtotalAmount: moneySchema,
  /** After both discount levels — what is owed before taxes. */
  totalAmount: moneySchema,
});
export type PurchaseOrderWithLinesDto = z.infer<typeof purchaseOrderWithLinesSchema>;

export const createPurchaseOrderLineSchema = z.object({
  productVariantId: z.string().uuid(),
  /** Line unit (carton, sack…); omitted/null = the product's base unit. */
  unitOfMeasureId: z.string().uuid().nullable().optional(),
  quantity: z.number().positive(),
  unitPrice: moneySchema,
  notes: z.string().nullable().optional(),
}).merge(createDiscountableSchema);
export type CreatePurchaseOrderLineDto = z.infer<typeof createPurchaseOrderLineSchema>;

export const createPurchaseOrderSchema = z.object({
  sourceQuotationId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().optional(),
  lines: z.array(createPurchaseOrderLineSchema).min(1).optional(),
  expectedDeliveryDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
}).merge(createDiscountableSchema);
export type CreatePurchaseOrderDto = z.infer<typeof createPurchaseOrderSchema>;

export const updatePurchaseOrderSchema = z.object({
  expectedDeliveryDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
  lines: z.array(createPurchaseOrderLineSchema).min(1).optional(),
}).merge(createDiscountableSchema);
export type UpdatePurchaseOrderDto = z.infer<typeof updatePurchaseOrderSchema>;
