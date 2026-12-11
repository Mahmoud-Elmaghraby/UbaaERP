import { z } from 'zod';
import { paymentVoidSchema } from '../sales/payment-received.contract';
import { moneySchema, nonNegativeMoneySchema } from '../inventory/money.contract';
import { receiptLotSchema } from './goods-receipt.contract';
import { documentTotalsSchema, lineTaxRuleIdsSchema, lineTaxSchema } from '../settings/tax-rule.contract';
import { pageQuerySchema, pageSchema } from '../common/paging.contract';
import { createDiscountableSchema, discountableSchema } from '../common/discount.contract';

export const purchaseInvoiceStatusSchema = z.enum(['draft', 'posted', 'cancelled']);
export type PurchaseInvoiceStatusDto = z.infer<typeof purchaseInvoiceStatusSchema>;

export const purchaseInvoiceLineSchema = z.object({
  id: z.guid(),
  purchaseInvoiceId: z.guid(),
  purchaseOrderLineId: z.guid(),
  productVariantId: z.guid(),
  unitOfMeasureId: z.guid().nullable().default(null),
  unitFactor: z.number().positive().default(1),
  quantityInvoiced: z.number().positive(),
  unitPrice: moneySchema,
  /** Line amount before taxes. */
  netAmount: moneySchema,
  taxes: z.array(lineTaxSchema),
  notes: z.string().nullable(),
  /** Migration 0168: the line's own expense account (service items only; null = the category's / the default). */
  expenseAccountId: z.guid().nullable().default(null),
  createdAt: z.coerce.date(),
})
  /** Migration 0151 (gap #71): the line's own discount; netAmount is after both discount levels. */
  .merge(discountableSchema);
export type PurchaseInvoiceLineDto = z.infer<typeof purchaseInvoiceLineSchema>;

export const purchaseInvoiceSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.guid().nullable().optional(),
  id: z.guid(),
  invoiceNumber: z.string().min(1),
  supplierInvoiceNumber: z.string().nullable(),
  purchaseOrderId: z.guid(),
  status: purchaseInvoiceStatusSchema,
  invoiceDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  notes: z.string().nullable(),
  customFields: z.record(z.string(), z.unknown()),
  pricesIncludeTax: z.boolean(),
  createdAt: z.coerce.date(),
  /** Migration 0144: set once the posted invoice was cancelled by a full return (#69). */
  voided: paymentVoidSchema.nullable().optional(),
  updatedAt: z.coerce.date(),
  /** Migration 0151: the lines' currency. */
  currency: z.string().nullable().optional(),
})
  /** Migration 0151 (gap #71): the document-level discount, spread over the lines' nets. */
  .merge(discountableSchema.partial());
export type PurchaseInvoiceDto = z.infer<typeof purchaseInvoiceSchema>;

export const purchaseInvoiceWithLinesSchema = purchaseInvoiceSchema.extend({
  lines: z.array(purchaseInvoiceLineSchema),
  ...documentTotalsSchema.shape,
  /** Both discount levels in the prices' terms (gap #71). */
  discountAmount: moneySchema,
  /** GET /purchase-invoices/:id only: what the edit page needs to reopen a draft (gap #73). */
  source: z
    .object({
      direct: z.boolean(),
      supplierId: z.guid(),
      warehouseId: z.guid().nullable(),
      lotsByPurchaseOrderLineId: z.record(z.string(), z.array(receiptLotSchema)),
    })
    .optional(),
});
export type PurchaseInvoiceWithLinesDto = z.infer<typeof purchaseInvoiceWithLinesSchema>;

export const createPurchaseInvoiceLineSchema = z.object({
  purchaseOrderLineId: z.guid(),
  quantityInvoiced: z.number().positive(),
  /** Defaults to the order line's price; must be in the order's currency. */
  unitPrice: nonNegativeMoneySchema.optional(),
  taxRuleIds: lineTaxRuleIdsSchema,
  notes: z.string().nullable().optional(),
  /** Service items only: the expense (or asset) account; omitted / null = the category's, else the default. */
  expenseAccountId: z.guid().nullable().optional(),
  /** Lots/serials — used only when the invoice also receives the goods (Goods Receipts disabled). */
  lots: z.array(receiptLotSchema).max(1000).optional(),
})
  /** Omitted = the order line's discount (gap #71). */
  .merge(createDiscountableSchema);
export type CreatePurchaseInvoiceLineDto = z.infer<typeof createPurchaseInvoiceLineSchema>;

export const createPurchaseInvoiceDirectLineSchema = z.object({
  productVariantId: z.guid(),
  /** Line unit (carton, sack…); omitted/null = the product's base unit. */
  unitOfMeasureId: z.guid().nullable().optional(),
  quantityInvoiced: z.number().positive(),
  unitPrice: nonNegativeMoneySchema,
  taxRuleIds: lineTaxRuleIdsSchema,
  notes: z.string().nullable().optional(),
  /** See createPurchaseInvoiceLineSchema.expenseAccountId. */
  expenseAccountId: z.guid().nullable().optional(),
  lots: z.array(receiptLotSchema).max(1000).optional(),
}).merge(createDiscountableSchema);
export type CreatePurchaseInvoiceDirectLineDto = z.infer<typeof createPurchaseInvoiceDirectLineSchema>;

/** Provide (purchaseOrderId + lines) OR (supplierId + directLines) — see PurchaseInvoicesService.create(). */
export const createPurchaseInvoiceSchema = z.object({
  purchaseOrderId: z.guid().optional(),
  lines: z.array(createPurchaseInvoiceLineSchema).min(1).optional(),
  supplierId: z.guid().optional(),
  directLines: z.array(createPurchaseInvoiceDirectLineSchema).min(1).optional(),
  warehouseId: z.guid().optional(),
  supplierInvoiceNumber: z.string().nullable().optional(),
  invoiceDate: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  /** Unit prices include VAT/table tax. Default false. */
  pricesIncludeTax: z.boolean().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
})
  /** The document discount; omitted = the order's (gap #71). */
  .merge(createDiscountableSchema);
export type CreatePurchaseInvoiceDto = z.infer<typeof createPurchaseInvoiceSchema>;

/**
 * PATCH /purchase-invoices/:id — a draft only, sent whole as on create (gap #73): supplierId + directLines for a
 * direct invoice, lines (purchaseOrderId may be repeated, never changed) for an invoice of a purchase order.
 */
export const updatePurchaseInvoiceSchema = createPurchaseInvoiceSchema;
export type UpdatePurchaseInvoiceDto = CreatePurchaseInvoiceDto;

/** A purchase invoice with supplier and money state (gap #83): what is paid, debited by returns, still owed. */
export const purchaseInvoiceRegisterRowSchema = z.object({
  id: z.guid(),
  branchId: z.guid().nullable(),
  invoiceNumber: z.string(),
  supplierInvoiceNumber: z.string().nullable(),
  status: purchaseInvoiceStatusSchema,
  invoiceDate: z.string().nullable(),
  /** Due date, or invoice date + the supplier's payment terms. */
  dueDate: z.string().nullable(),
  supplierId: z.guid(),
  supplierName: z.string(),
  purchaseOrderId: z.guid(),
  currency: z.string(),
  totalMinorUnits: z.string(),
  /** Posted supplier payments and financial debit notes allocated. */
  paidMinorUnits: z.string(),
  /** Purchase debit notes (returns) credited, spread over the order's invoices oldest first. */
  debitedMinorUnits: z.string(),
  outstandingMinorUnits: z.string(),
  overdueDays: z.number().int(),
  createdAt: z.coerce.date(),
});
export type PurchaseInvoiceRegisterRowDto = z.infer<typeof purchaseInvoiceRegisterRowSchema>;

/** GET /purchase-invoices/register — with `limit` one page, without it the plain list. */
export const purchaseInvoiceRegisterQuerySchema = pageQuerySchema.extend({
  supplierId: z.guid().optional(),
  status: purchaseInvoiceStatusSchema.optional(),
  openOnly: z.enum(['true', 'false']).optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  branchId: z.guid().optional(),
  sort: z.enum(['newest', 'oldest', 'total_desc', 'outstanding_desc']).optional(),
});
export type PurchaseInvoiceRegisterQueryDto = z.infer<typeof purchaseInvoiceRegisterQuerySchema>;
export const purchaseInvoiceRegisterPageSchema = pageSchema(purchaseInvoiceRegisterRowSchema).extend({
  /** Per status tab, for the same filters without the status / open-only one. */
  statusCounts: z.object({ all: z.number().int(), draft: z.number().int(), posted: z.number().int(), cancelled: z.number().int(), unpaid: z.number().int() }),
});
export type PurchaseInvoiceRegisterPageDto = z.infer<typeof purchaseInvoiceRegisterPageSchema>;

