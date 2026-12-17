import { z } from 'zod';
import { moneySchema } from './money.contract';

export const stockLevelSchema = z.object({
  id: z.guid(),
  productVariantId: z.guid(),
  locationId: z.guid(),
  warehouseId: z.guid(),
  quantityOnHand: z.number(),
  reorderPoint: z.number().nullable(),
  /** Null when the caller lacks inventory.costs.view. */
  averageCost: moneySchema.nullable(),
  /**
   * Gap #35 (migration 0173): on the warehouse's DEFAULT (sellable) location row only — what confirmed sales orders
   * promised from this warehouse still wait for, base units. Absent on other locations.
   */
  reserved: z.number().optional(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type StockLevelDto = z.infer<typeof stockLevelSchema>;

/** GET /stock/availability (gaps #93 / #35): per item in one warehouse, base units, for selling. */
export const stockAvailabilityQuerySchema = z.object({
  warehouseId: z.guid(),
  /** Comma-separated variant ids (up to 200). */
  variantIds: z
    .string()
    .transform((value) => value.split(',').map((id) => id.trim()).filter(Boolean))
    .pipe(z.array(z.guid()).min(1).max(200)),
  /** The order being edited: what it reserves itself is not taken off. */
  excludeOrderId: z.guid().optional(),
});
export type StockAvailabilityQueryDto = z.infer<typeof stockAvailabilityQuerySchema>;

export const stockAvailabilitySchema = z.object({
  productVariantId: z.guid(),
  /** On the shelf at the sellable location, expired lots left out. */
  onHand: z.number(),
  /** Confirmed documents about to take it out. */
  pending: z.number(),
  /** Confirmed sales orders from this warehouse not delivered yet. */
  reserved: z.number(),
  /** onHand − pending − reserved; may be negative. */
  available: z.number(),
});
export type StockAvailabilityDto = z.infer<typeof stockAvailabilitySchema>;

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
