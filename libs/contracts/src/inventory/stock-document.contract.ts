import { z } from 'zod';
import { updateOf } from '../common/update-schema';
import { moneySchema, nonNegativeMoneySchema } from './money.contract';
import { documentPageQuerySchema } from '../common/paging.contract';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ---- Warehouse transfers (migration 0083) ---------------------------------

export const stockTransferStatusSchema = z.enum(['draft', 'in_transit', 'received', 'cancelled']);
export type StockTransferStatusDto = z.infer<typeof stockTransferStatusSchema>;

export const stockTransferSchema = z.object({
  id: z.guid(),
  transferNumber: z.string(),
  status: stockTransferStatusSchema,
  fromWarehouseId: z.guid(),
  fromLocationId: z.guid(),
  toWarehouseId: z.guid(),
  toLocationId: z.guid(),
  transferDate: z.string(),
  notes: z.string().nullable(),
  createdBy: z.guid().nullable(),
  dispatchedBy: z.guid().nullable(),
  dispatchedAt: z.coerce.date().nullable(),
  receivedBy: z.guid().nullable(),
  receivedAt: z.coerce.date().nullable(),
  cancelledBy: z.guid().nullable(),
  cancelledAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  /** Filled on the paged list (gap #59). */
  fromWarehouseName: z.string().optional(),
  toWarehouseName: z.string().optional(),
  /** Paged list: still in transit longer than the inventory setting allows (W7). */
  late: z.boolean().optional(),
});
export type StockTransferDto = z.infer<typeof stockTransferSchema>;

/**
 * GET /stock-transfers and /van-loads. With `limit` / `offset`: one page of the filtered list (gap #59) — status tab
 * (draft / in transit / received / cancelled), from / to / either warehouse, transfer date, branch (either side), search
 * by number or warehouse name. Without: the plain list.
 */
export const stockTransferQuerySchema = documentPageQuerySchema.extend({
  status: stockTransferStatusSchema.optional(),
  /** Either side. */
  warehouseId: z.guid().optional(),
  fromWarehouseId: z.guid().optional(),
  toWarehouseId: z.guid().optional(),
  /** /van-loads (staff): one van's loads. */
  vanWarehouseId: z.guid().optional(),
  /** 'true': only transfers in transit longer than the inventory setting allows (W7). */
  late: z.enum(['true', 'false']).optional(),
});
export type StockTransferQueryDto = z.infer<typeof stockTransferQuerySchema>;

/** GET /stock-transfers/awaiting-receipt (W7): in transit into the user's warehouses (vans aside), and the late ones. */
export const transfersAwaitingReceiptSchema = z.object({
  waiting: z.number().int(),
  late: z.number().int(),
  lateAfterDays: z.number().int(),
});
export type TransfersAwaitingReceiptDto = z.infer<typeof transfersAwaitingReceiptSchema>;

export const transferLotSchema = z.object({
  lotNumber: z.string().trim().min(1).max(100),
  quantity: z.number().positive(),
});

export const stockTransferLineSchema = z.object({
  id: z.guid(),
  lineNumber: z.number().int(),
  productVariantId: z.guid(),
  quantity: z.number(),
  unitOfMeasureId: z.guid().nullable(),
  unitFactor: z.number(),
  lots: z.array(transferLotSchema),
  /** Base units that left the source (0 until dispatched). */
  dispatchedQuantity: z.number(),
  /** Null when the caller lacks inventory.costs.view, or before dispatch. */
  dispatchedValue: moneySchema.nullable(),
  /** Base units received; null until received. */
  receivedQuantity: z.number().nullable(),
  notes: z.string().nullable(),
});
export type StockTransferLineDto = z.infer<typeof stockTransferLineSchema>;

export const stockTransferWithLinesSchema = stockTransferSchema.extend({ lines: z.array(stockTransferLineSchema) });
export type StockTransferWithLinesDto = z.infer<typeof stockTransferWithLinesSchema>;

export const stockTransferLineInputSchema = z.object({
  productVariantId: z.guid(),
  quantity: z.number().positive(),
  unitOfMeasureId: z.guid().nullable().optional(),
  lots: z.array(transferLotSchema).max(500).optional(),
  notes: z.string().max(500).nullable().optional(),
});

export const createStockTransferSchema = z.object({
  fromWarehouseId: z.guid(),
  fromLocationId: z.guid().nullable().optional(),
  toWarehouseId: z.guid(),
  toLocationId: z.guid().nullable().optional(),
  transferDate: isoDate.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  lines: z.array(stockTransferLineInputSchema).min(1).max(1000),
});
export type CreateStockTransferDto = z.infer<typeof createStockTransferSchema>;

export const updateStockTransferSchema = updateOf(createStockTransferSchema.partial());
export type UpdateStockTransferDto = z.infer<typeof updateStockTransferSchema>;

export const receiveStockTransferSchema = z.object({
  lines: z
    .array(z.object({ lineId: z.guid(), receivedQuantity: z.number().min(0) }))
    .max(1000)
    .optional(),
});
export type ReceiveStockTransferDto = z.infer<typeof receiveStockTransferSchema>;

export const inTransitValueSchema = z.object({
  toWarehouseId: z.guid(),
  transfers: z.number().int(),
  value: moneySchema,
});
export type InTransitValueDto = z.infer<typeof inTransitValueSchema>;

// ---- Stock adjustments & reasons (migration 0084) -------------------------

export const reasonDirectionSchema = z.enum(['increase', 'decrease', 'both']);
export const adjustmentDirectionSchema = z.enum(['increase', 'decrease']);

export const stockAdjustmentReasonSchema = z.object({
  id: z.guid(),
  name: z.string(),
  direction: reasonDirectionSchema,
  accountId: z.guid().nullable(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
});
export type StockAdjustmentReasonDto = z.infer<typeof stockAdjustmentReasonSchema>;

export const createStockAdjustmentReasonSchema = z.object({
  name: z.string().trim().min(1).max(100),
  direction: reasonDirectionSchema.optional(),
  accountId: z.guid().nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
});
export type CreateStockAdjustmentReasonDto = z.infer<typeof createStockAdjustmentReasonSchema>;
export const updateStockAdjustmentReasonSchema = updateOf(createStockAdjustmentReasonSchema.partial());
export type UpdateStockAdjustmentReasonDto = z.infer<typeof updateStockAdjustmentReasonSchema>;

export const stockAdjustmentStatusSchema = z.enum(['draft', 'posted', 'cancelled']);
export type StockAdjustmentStatusDto = z.infer<typeof stockAdjustmentStatusSchema>;

export const stockAdjustmentSchema = z.object({
  id: z.guid(),
  adjustmentNumber: z.string(),
  status: stockAdjustmentStatusSchema,
  warehouseId: z.guid(),
  locationId: z.guid(),
  reasonId: z.guid().nullable(),
  adjustmentDate: z.string(),
  notes: z.string().nullable(),
  createdBy: z.guid().nullable(),
  postedBy: z.guid().nullable(),
  postedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type StockAdjustmentDto = z.infer<typeof stockAdjustmentSchema>;

/** The adjustments list (gap #59): with `limit`/`offset` one page (status tabs, warehouse, date, branch, search). */
export const stockAdjustmentQuerySchema = documentPageQuerySchema.extend({
  status: stockAdjustmentStatusSchema.optional(),
  warehouseId: z.guid().optional(),
});
export type StockAdjustmentQueryDto = z.infer<typeof stockAdjustmentQuerySchema>;

export const stockAdjustmentLineSchema = z.object({
  id: z.guid(),
  lineNumber: z.number().int(),
  productVariantId: z.guid(),
  direction: adjustmentDirectionSchema,
  quantity: z.number(),
  unitOfMeasureId: z.guid().nullable(),
  unitFactor: z.number(),
  /** Null when the caller lacks inventory.costs.view. */
  unitCost: moneySchema.nullable(),
  lotNumber: z.string().nullable(),
  expiryDate: z.string().nullable(),
  reasonId: z.guid().nullable(),
  postedValue: moneySchema.nullable(),
  notes: z.string().nullable(),
});
export type StockAdjustmentLineDto = z.infer<typeof stockAdjustmentLineSchema>;

export const stockAdjustmentWithLinesSchema = stockAdjustmentSchema.extend({
  lines: z.array(stockAdjustmentLineSchema),
});
export type StockAdjustmentWithLinesDto = z.infer<typeof stockAdjustmentWithLinesSchema>;

export const stockAdjustmentLineInputSchema = z.object({
  productVariantId: z.guid(),
  direction: adjustmentDirectionSchema,
  quantity: z.number().positive(),
  unitOfMeasureId: z.guid().nullable().optional(),
  unitCost: nonNegativeMoneySchema.nullable().optional(),
  lotNumber: z.string().trim().max(100).nullable().optional(),
  expiryDate: isoDate.nullable().optional(),
  reasonId: z.guid().nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
});

export const createStockAdjustmentSchema = z.object({
  warehouseId: z.guid(),
  locationId: z.guid().nullable().optional(),
  reasonId: z.guid().nullable().optional(),
  adjustmentDate: isoDate.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  lines: z.array(stockAdjustmentLineInputSchema).min(1).max(2000),
  /** Post right away (one step) instead of saving a draft. */
  post: z.boolean().optional(),
});
export type CreateStockAdjustmentDto = z.infer<typeof createStockAdjustmentSchema>;
export const updateStockAdjustmentSchema = updateOf(createStockAdjustmentSchema.omit({ post: true }).partial());
export type UpdateStockAdjustmentDto = z.infer<typeof updateStockAdjustmentSchema>;

/**
 * Migration 0158: the rep's van. A load request is a draft transfer into the van; the storekeeper
 * dispatches it like any transfer, the rep confirms receipt (POST /van-loads/:id/receive).
 */
export const repVanSchema = z.object({
  warehouseId: z.guid(),
  warehouseName: z.string(),
  branchId: z.guid(),
  isActive: z.boolean(),
  loadFromWarehouseId: z.guid().nullable(),
  salesRepId: z.guid(),
  salesRepName: z.string(),
});
export type RepVanDto = z.infer<typeof repVanSchema>;

export const createVanLoadSchema = z.object({
  /** Staff only: the van to load. A rep always loads his own van. */
  vanWarehouseId: z.guid().optional(),
  /** Defaults to the van's «load from» warehouse. */
  fromWarehouseId: z.guid().optional(),
  transferDate: isoDate.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  lines: z.array(stockTransferLineInputSchema).min(1).max(1000),
});
export type CreateVanLoadDto = z.infer<typeof createVanLoadSchema>;

export const updateVanLoadSchema = updateOf(createVanLoadSchema.omit({ vanWarehouseId: true }).partial());
export type UpdateVanLoadDto = z.infer<typeof updateVanLoadSchema>;
