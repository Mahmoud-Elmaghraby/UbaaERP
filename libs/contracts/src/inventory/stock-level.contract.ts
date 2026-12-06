import { z } from 'zod';
import { moneySchema } from './money.contract';

export const stockLevelSchema = z.object({
  id: z.string().uuid(),
  productVariantId: z.string().uuid(),
  locationId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  quantityOnHand: z.number(),
  reorderPoint: z.number().nullable(),
  /** Null when the caller lacks inventory.costs.view. */
  averageCost: moneySchema.nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type StockLevelDto = z.infer<typeof stockLevelSchema>;

/**
 * A row of the rep's own van stock (GET /van-loads/my-van/stock). `damaged`: it sits in the van's damaged / expired
 * location (returns taken back from shops) — on the van, but never sold from; it goes back at the settlement (W6).
 */
export const vanStockLevelSchema = stockLevelSchema.extend({ damaged: z.boolean() });
export type VanStockLevelDto = z.infer<typeof vanStockLevelSchema>;

export const setReorderPointSchema = z.object({
  reorderPoint: z.number().min(0).nullable(),
});
export type SetReorderPointDto = z.infer<typeof setReorderPointSchema>;
