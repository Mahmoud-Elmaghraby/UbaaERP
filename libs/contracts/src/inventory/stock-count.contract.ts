import { z } from 'zod';
import { moneySchema, nonNegativeMoneySchema } from './money.contract';
import { documentPageQuerySchema } from '../common/paging.contract';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const stockCountKindSchema = z.enum(['opening', 'stocktake']);
export type StockCountKindDto = z.infer<typeof stockCountKindSchema>;
export const stockCountStatusSchema = z.enum(['draft', 'posted', 'cancelled']);
export type StockCountStatusDto = z.infer<typeof stockCountStatusSchema>;

/** The counts list (gap #59): with `limit`/`offset` one page of one kind (status tabs, warehouse, date, branch, search). */
export const stockCountQuerySchema = documentPageQuerySchema.extend({
  kind: stockCountKindSchema.optional(),
  status: stockCountStatusSchema.optional(),
  warehouseId: z.guid().optional(),
});
export type StockCountQueryDto = z.infer<typeof stockCountQuerySchema>;

export const stockCountSchema = z.object({
  id: z.guid(),
  countNumber: z.string(),
  kind: stockCountKindSchema,
  warehouseId: z.guid(),
  status: stockCountStatusSchema,
  countDate: z.string().nullable(),
  notes: z.string().nullable(),
  createdBy: z.guid().nullable(),
  postedBy: z.guid().nullable(),
  postedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type StockCountDto = z.infer<typeof stockCountSchema>;

export const stockCountLineSchema = z.object({
  id: z.guid(),
  stockCountId: z.guid(),
  productVariantId: z.guid(),
  locationId: z.guid(),
  lotNumber: z.string().nullable(),
  expiryDate: z.string().nullable(),
  systemQuantity: z.number(),
  countedQuantity: z.number().nullable(),
  unitCost: moneySchema.nullable(),
});
export type StockCountLineDto = z.infer<typeof stockCountLineSchema>;

export const stockCountWithLinesSchema = stockCountSchema.extend({ lines: z.array(stockCountLineSchema) });
export type StockCountWithLinesDto = z.infer<typeof stockCountWithLinesSchema>;

export const createStockCountSchema = z.object({
  kind: stockCountKindSchema,
  warehouseId: z.guid(),
  countDate: isoDate.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export type CreateStockCountDto = z.infer<typeof createStockCountSchema>;

export const updateStockCountSchema = z.object({
  countDate: isoDate.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export type UpdateStockCountDto = z.infer<typeof updateStockCountSchema>;

export const upsertStockCountLineSchema = z.object({
  productVariantId: z.guid(),
  locationId: z.guid().optional(),
  lotNumber: z.string().trim().max(100).nullable().optional(),
  expiryDate: isoDate.nullable().optional(),
  countedQuantity: z.number().min(0).nullable(),
  unitCost: nonNegativeMoneySchema.nullable().optional(),
});
export type UpsertStockCountLineDto = z.infer<typeof upsertStockCountLineSchema>;

export const upsertStockCountLinesSchema = z.object({
  lines: z.array(upsertStockCountLineSchema).min(1).max(5000),
});
export type UpsertStockCountLinesDto = z.infer<typeof upsertStockCountLinesSchema>;

export const loadStockCountSchema = z.object({
  categoryIds: z.array(z.guid()).max(500).optional(),
  /** Only these locations of the count's warehouse (cycle counting shelf by shelf). */
  locationIds: z.array(z.guid()).max(500).optional(),
});
export type LoadStockCountDto = z.infer<typeof loadStockCountSchema>;

/** كارت الصنف */
export const itemCardMovementSchema = z.object({
  id: z.guid(),
  createdAt: z.coerce.date(),
  movementDate: z.string(),
  warehouseId: z.guid(),
  movementType: z.string(),
  quantity: z.number(),
  balance: z.number(),
  unitCost: moneySchema.nullable(),
  referenceType: z.string().nullable(),
  referenceId: z.string().nullable(),
  referenceNumber: z.string().nullable(),
  /** Customer / supplier of the source document, when it has one. */
  partyName: z.string().nullable(),
  lotNumber: z.string().nullable(),
  notes: z.string().nullable(),
});
export type ItemCardMovementDto = z.infer<typeof itemCardMovementSchema>;

export const itemCardSchema = z.object({
  productVariantId: z.guid(),
  warehouseId: z.guid().nullable(),
  openingQuantity: z.number(),
  closingQuantity: z.number(),
  totalIn: z.number(),
  totalOut: z.number(),
  truncated: z.boolean(),
  movements: z.array(itemCardMovementSchema),
});
export type ItemCardDto = z.infer<typeof itemCardSchema>;

export const stockValuationRowSchema = z.object({
  productVariantId: z.guid(),
  productName: z.string(),
  productCode: z.string(),
  sku: z.string(),
  categoryId: z.guid().nullable(),
  warehouseId: z.guid(),
  warehouseName: z.string(),
  quantity: z.number(),
  value: moneySchema,
});
export type StockValuationRowDto = z.infer<typeof stockValuationRowSchema>;

/** Month-end reconciliation: stock (shelves + in transit) vs the ledger's inventory account. */
export const stockValuationSummarySchema = z.object({
  stockValue: z.string(),
  inTransitValue: z.string(),
  /** Null when no inventory account is mapped in Accounting settings. */
  ledgerBalance: z.string().nullable(),
  /** stock + in transit − ledger; null without a ledger balance. */
  difference: z.string().nullable(),
});
export type StockValuationSummaryDto = z.infer<typeof stockValuationSummarySchema>;

export const lowStockRowSchema = z.object({
  productVariantId: z.guid(),
  productName: z.string(),
  productCode: z.string(),
  sku: z.string(),
  warehouseId: z.guid(),
  warehouseName: z.string(),
  locationId: z.guid(),
  quantity: z.number(),
  reorderPoint: z.number(),
});
export type LowStockRowDto = z.infer<typeof lowStockRowSchema>;
