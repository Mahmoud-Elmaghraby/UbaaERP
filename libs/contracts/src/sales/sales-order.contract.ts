import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { createDiscountableSchema, discountableSchema } from '../common/discount.contract';

export const salesOrderStatusSchema = z.enum([
  'draft',
  'confirmed',
  'partially_delivered',
  'fully_delivered',
  'cancelled',
]);
export type SalesOrderStatusDto = z.infer<typeof salesOrderStatusSchema>;

// Discount schemas moved to common/discount.contract.ts (shared with purchases, gap #71).

export const salesOrderLineSchema = z
  .object({
    id: z.guid(),
    salesOrderId: z.guid(),
    productVariantId: z.guid(),
    unitOfMeasureId: z.guid().nullable().default(null),
    unitFactor: z.number().positive().default(1),
    quantity: z.number().positive(),
    unitPrice: moneySchema,
    notes: z.string().nullable(),
    createdAt: z.coerce.date(),
  })
  .merge(discountableSchema);
export type SalesOrderLineDto = z.infer<typeof salesOrderLineSchema>;

export const salesOrderSchema = z
  .object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.guid().nullable().optional(),
    id: z.guid(),
    soNumber: z.string().min(1),
    customerId: z.guid(),
    sourceQuotationId: z.guid().nullable(),
    status: salesOrderStatusSchema,
    /** Populated from the order's own lines at creation (migration 0062) — null only for orders created before that migration. */
    currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
    /** Sales rep (migration 0110); null = none. */
    salesRepId: z.guid().nullable().default(null),
    /** Migration 0173: the warehouse the order is promised from — a confirmed order reserves its undelivered rest there. */
    warehouseId: z.guid().nullable().default(null),
    /** Migration 0173 (gap #90): «close the rest» — the undelivered rest is no longer owed nor reserved. */
    closedAt: z.coerce.date().nullable().default(null),
    closeReason: z.string().nullable().default(null),
    notes: z.string().nullable(),
    customFields: z.record(z.string(), z.unknown()),
    createdAt: z.coerce.date(),
    updatedAt: z.coerce.date(),
  })
  .merge(discountableSchema);
export type SalesOrderDto = z.infer<typeof salesOrderSchema>;

export const salesOrderWithLinesSchema = salesOrderSchema.extend({
  lines: z.array(salesOrderLineSchema),
  /** Sum of each line's net-of-line-discount amount, BEFORE the header-level discount. */
  subtotalAmount: moneySchema,
  /** subtotalAmount with the header-level discount (if any) applied — the actual amount owed. */
  totalAmount: moneySchema,
});
export type SalesOrderWithLinesDto = z.infer<typeof salesOrderWithLinesSchema>;

/** GET /sales-orders row: the header plus its server-computed total (after both
 * discount levels; null only for an order with no lines). */
export const salesOrderListItemSchema = salesOrderSchema.extend({
  totalAmount: moneySchema.nullable(),
  /** Set on the paged list (gap #59): the customer, and what non-cancelled invoices already bill (minor units). */
  customerName: z.string().optional(),
  invoicedMinorUnits: z.string().optional(),
});
export type SalesOrderListItemDto = z.infer<typeof salesOrderListItemSchema>;

export const createSalesOrderLineSchema = z
  .object({
    productVariantId: z.guid(),
    /** Line unit (carton, sack…); omitted/null = the product's base unit. */
    unitOfMeasureId: z.guid().nullable().optional(),
    quantity: z.number().positive(),
    unitPrice: moneySchema,
    notes: z.string().nullable().optional(),
  })
  .merge(createDiscountableSchema);
export type CreateSalesOrderLineDto = z.infer<typeof createSalesOrderLineSchema>;

export const createSalesOrderSchema = z
  .object({
    sourceQuotationId: z.guid().nullable().optional(),
    customerId: z.guid().optional(),
    lines: z.array(createSalesOrderLineSchema).min(1).optional(),
    /** Omitted = the customer's default rep; null = none. */
    salesRepId: z.guid().nullable().optional(),
    /** Migration 0173: omitted = the branch's only warehouse (none when it has several); null = none. */
    warehouseId: z.guid().nullable().optional(),
    notes: z.string().nullable().optional(),
    customFields: z.record(z.string(), z.unknown()).optional(),
  })
  .merge(createDiscountableSchema);
export type CreateSalesOrderDto = z.infer<typeof createSalesOrderSchema>;

export const updateSalesOrderSchema = z
  .object({
    notes: z.string().nullable().optional(),
    customFields: z.record(z.string(), z.unknown()).optional(),
    lines: z.array(createSalesOrderLineSchema).min(1).optional(),
    salesRepId: z.guid().nullable().optional(),
    warehouseId: z.guid().nullable().optional(),
  })
  .merge(createDiscountableSchema);
export type UpdateSalesOrderDto = z.infer<typeof updateSalesOrderSchema>;

/** POST /sales-orders/:id/close (gap #90): what is not delivered yet won't be, and why. */
export const closeSalesOrderSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});
export type CloseSalesOrderDto = z.infer<typeof closeSalesOrderSchema>;
