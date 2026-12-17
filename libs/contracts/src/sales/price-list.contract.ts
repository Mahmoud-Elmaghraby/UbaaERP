import { z } from 'zod';

const currencySchema = z.string().regex(/^[A-Z]{3}$/, 'currency must be a three-letter ISO 4217 code');
/** Decimal text, up to 3 places (quantities) — never a float on the wire. */
const quantityTextSchema = z.string().regex(/^\d+(\.\d{1,3})?$/, 'Must be a non-negative number');
/** Signed %, two places: −100 (free) … +1000. Negative = discount, positive = markup. */
/** Inclusive calendar date, YYYY-MM-DD. */
const dateTextSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be a date (YYYY-MM-DD)');
const adjustTextSchema = z
  .string()
  .regex(/^-?\d+(\.\d{1,2})?$/, 'Must be a number')
  .refine((v) => Number(v) >= -100 && Number(v) <= 1000, 'Must be between -100 and 1000');

/**
 * One fixed price: a product (all its variants) or one variant, in one unit, from a minimum quantity in that unit
 * (base units when no unit), optionally only between two dates (a temporary offer) — migration 0174, gap #92.
 */
export const priceListItemSchema = z.object({
  id: z.guid(),
  productId: z.guid(),
  /** Null = every variant of the product. */
  productVariantId: z.guid().nullable(),
  /** Null = the base unit (a carton line then pays N × this price unless the carton has a price of its own). */
  unitOfMeasureId: z.guid().nullable().default(null),
  validFrom: dateTextSchema.nullable().default(null),
  validTo: dateTextSchema.nullable().default(null),
  minQuantity: quantityTextSchema,
  /** Minor units, in the list's currency. */
  priceAmountMinorUnits: z.string().regex(/^\d+$/),
});
export type PriceListItemDto = z.infer<typeof priceListItemSchema>;

/** 'sale': customers and sales documents; 'purchase': suppliers and purchase documents (migration 0115). */
export const priceListKindSchema = z.enum(['sale', 'purchase']);
export type PriceListKindDto = z.infer<typeof priceListKindSchema>;

export const priceListSummarySchema = z.object({
  id: z.guid(),
  kind: priceListKindSchema.default('sale'),
  name: z.string(),
  currency: z.string(),
  /**
   * Migration 0122 — signed % on the normal sale (or purchase) price for items without a fixed
   * price: "-10" = 10% off, "15" = 15% above (an online channel), "0" = none.
   */
  adjustPercent: z.string(),
  isActive: z.boolean(),
  /** Migration 0174: the list applies only between these dates (inclusive); null = open. */
  validFrom: dateTextSchema.nullable().default(null),
  validTo: dateTextSchema.nullable().default(null),
  notes: z.string().nullable(),
  itemCount: z.number().int(),
  customerCount: z.number().int(),
  supplierCount: z.number().int().default(0),
});
export type PriceListSummaryDto = z.infer<typeof priceListSummarySchema>;

/** A % for one category (and its sub-categories without a rule of their own). */
export const priceListCategoryRuleSchema = z.object({
  categoryId: z.guid(),
  adjustPercent: adjustTextSchema,
});
export type PriceListCategoryRuleDto = z.infer<typeof priceListCategoryRuleSchema>;

export const priceListSchema = priceListSummarySchema.extend({
  items: z.array(priceListItemSchema),
  categoryRules: z.array(priceListCategoryRuleSchema).default([]),
  /**
   * Every category the rules reach, with the % that applies to it (its own rule, or the nearest
   * parent's) — computed by the API, so the pricer needs no category tree.
   */
  categoryAdjust: z.record(z.string(), z.string()).default({}),
});
export type PriceListDto = z.infer<typeof priceListSchema>;

export const savePriceListItemSchema = z.object({
  productId: z.guid(),
  productVariantId: z.guid().nullable().optional(),
  unitOfMeasureId: z.guid().nullable().optional(),
  validFrom: dateTextSchema.nullable().optional(),
  validTo: dateTextSchema.nullable().optional(),
  minQuantity: quantityTextSchema.optional(),
  priceAmountMinorUnits: z.string().regex(/^\d+$/, 'amountMinorUnits must be a non-negative integer string'),
});
export type SavePriceListItemDto = z.infer<typeof savePriceListItemSchema>;

/** Header + the full item set (replaces the list's items). */
export const savePriceListSchema = z.object({
  name: z.string().trim().min(1).max(80),
  currency: currencySchema,
  adjustPercent: adjustTextSchema.optional(),
  isActive: z.boolean().optional(),
  validFrom: dateTextSchema.nullable().optional(),
  validTo: dateTextSchema.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  items: z.array(savePriceListItemSchema).max(20000),
  categoryRules: z.array(priceListCategoryRuleSchema).max(2000).optional(),
});
export type SavePriceListDto = z.infer<typeof savePriceListSchema>;
