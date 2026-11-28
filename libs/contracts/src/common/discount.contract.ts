import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';

/**
 * A line or document discount (sales orders 0062, purchase orders / invoices 0151): a percentage (0–100) or a fixed
 * Money amount, never both. Shared by sales and purchases.
 */
export const discountTypeSchema = z.enum(['percentage', 'fixed']);
export type DiscountTypeDto = z.infer<typeof discountTypeSchema>;

/** As read: every field present (null = no discount). */
export const discountableSchema = z.object({
  discountType: discountTypeSchema.nullable(),
  discountPercentage: z.number().min(0).max(100).nullable(),
  discountFixedAmount: moneySchema.nullable(),
});

/** As written: every field optional. */
export const createDiscountableSchema = z.object({
  discountType: discountTypeSchema.nullable().optional(),
  discountPercentage: z.number().min(0).max(100).nullable().optional(),
  discountFixedAmount: moneySchema.nullable().optional(),
});
