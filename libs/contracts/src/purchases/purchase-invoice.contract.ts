import { z } from 'zod';
import { paymentVoidSchema } from '../sales/payment-received.contract';
import { moneySchema, nonNegativeMoneySchema } from '../inventory/money.contract';
import { receiptLotSchema } from './goods-receipt.contract';
import { documentTotalsSchema, lineTaxRuleIdsSchema, lineTaxSchema } from '../settings/tax-rule.contract';

export const purchaseInvoiceStatusSchema = z.enum(['draft', 'posted', 'cancelled']);
export type PurchaseInvoiceStatusDto = z.infer<typeof purchaseInvoiceStatusSchema>;

export const purchaseInvoiceLineSchema = z.object({
  id: z.string().uuid(),
  purchaseInvoiceId: z.string().uuid(),
  purchaseOrderLineId: z.string().uuid(),
  productVariantId: z.string().uuid(),
  unitOfMeasureId: z.string().uuid().nullable().default(null),
  unitFactor: z.number().positive().default(1),
  quantityInvoiced: z.number().positive(),
  unitPrice: moneySchema,
  /** Line amount before taxes. */
  netAmount: moneySchema,
  taxes: z.array(lineTaxSchema),
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type PurchaseInvoiceLineDto = z.infer<typeof purchaseInvoiceLineSchema>;

export const purchaseInvoiceSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.string().uuid().nullable().optional(),
  id: z.string().uuid(),
  invoiceNumber: z.string().min(1),
  supplierInvoiceNumber: z.string().nullable(),
  purchaseOrderId: z.string().uuid(),
  status: purchaseInvoiceStatusSchema,
  invoiceDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  notes: z.string().nullable(),
  customFields: z.record(z.unknown()),
  pricesIncludeTax: z.boolean(),
  createdAt: z.coerce.date(),
  /** Migration 0144: set once the posted invoice was cancelled by a full return (#69). */
  voided: paymentVoidSchema.nullable().optional(),
  updatedAt: z.coerce.date(),
});
export type PurchaseInvoiceDto = z.infer<typeof purchaseInvoiceSchema>;

export const purchaseInvoiceWithLinesSchema = purchaseInvoiceSchema.extend({
  lines: z.array(purchaseInvoiceLineSchema),
  ...documentTotalsSchema.shape,
});
export type PurchaseInvoiceWithLinesDto = z.infer<typeof purchaseInvoiceWithLinesSchema>;

export const createPurchaseInvoiceLineSchema = z.object({
  purchaseOrderLineId: z.string().uuid(),
  quantityInvoiced: z.number().positive(),
  /** Defaults to the order line's price; must be in the order's currency. */
  unitPrice: nonNegativeMoneySchema.optional(),
  taxRuleIds: lineTaxRuleIdsSchema,
  notes: z.string().nullable().optional(),
  /** Lots/serials — used only when the invoice also receives the goods (Goods Receipts disabled). */
  lots: z.array(receiptLotSchema).max(1000).optional(),
});
export type CreatePurchaseInvoiceLineDto = z.infer<typeof createPurchaseInvoiceLineSchema>;

export const createPurchaseInvoiceDirectLineSchema = z.object({
  productVariantId: z.string().uuid(),
  /** Line unit (carton, sack…); omitted/null = the product's base unit. */
  unitOfMeasureId: z.string().uuid().nullable().optional(),
  quantityInvoiced: z.number().positive(),
  unitPrice: nonNegativeMoneySchema,
  taxRuleIds: lineTaxRuleIdsSchema,
  notes: z.string().nullable().optional(),
  lots: z.array(receiptLotSchema).max(1000).optional(),
});
export type CreatePurchaseInvoiceDirectLineDto = z.infer<typeof createPurchaseInvoiceDirectLineSchema>;

/** Provide (purchaseOrderId + lines) OR (supplierId + directLines) — see PurchaseInvoicesService.create(). */
export const createPurchaseInvoiceSchema = z.object({
  purchaseOrderId: z.string().uuid().optional(),
  lines: z.array(createPurchaseInvoiceLineSchema).min(1).optional(),
  supplierId: z.string().uuid().optional(),
  directLines: z.array(createPurchaseInvoiceDirectLineSchema).min(1).optional(),
  warehouseId: z.string().uuid().optional(),
  supplierInvoiceNumber: z.string().nullable().optional(),
  invoiceDate: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  /** Unit prices include VAT/table tax. Default false. */
  pricesIncludeTax: z.boolean().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
});
export type CreatePurchaseInvoiceDto = z.infer<typeof createPurchaseInvoiceSchema>;
