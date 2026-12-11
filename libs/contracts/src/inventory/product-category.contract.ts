import { z } from 'zod';
import { updateOf } from '../common/update-schema';

export const productCategorySchema = z.object({
  id: z.guid(),
  name: z.string(),
  parentId: z.guid().nullable(),
  isActive: z.boolean(),
  /** Migration 0135: posting accounts (null = the parent category's, else the accounting default). */
  revenueAccountId: z.guid().nullable(),
  cogsAccountId: z.guid().nullable(),
  inventoryAccountId: z.guid().nullable(),
  /** Migration 0168: expense account of the category's service items on purchase invoices (null = parent's / default). */
  purchaseExpenseAccountId: z.guid().nullable().default(null),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type ProductCategoryDto = z.infer<typeof productCategorySchema>;

export const createProductCategorySchema = z.object({
  name: z.string().trim().min(1).max(120),
  parentId: z.guid().nullable().optional(),
  isActive: z.boolean().optional(),
  revenueAccountId: z.guid().nullable().optional(),
  cogsAccountId: z.guid().nullable().optional(),
  inventoryAccountId: z.guid().nullable().optional(),
  purchaseExpenseAccountId: z.guid().nullable().optional(),
});
export type CreateProductCategoryDto = z.infer<typeof createProductCategorySchema>;

export const updateProductCategorySchema = updateOf(createProductCategorySchema.partial());
export type UpdateProductCategoryDto = z.infer<typeof updateProductCategorySchema>;

export const productBrandSchema = z.object({
  id: z.guid(),
  name: z.string(),
  isActive: z.boolean(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type ProductBrandDto = z.infer<typeof productBrandSchema>;

export const createProductBrandSchema = z.object({
  name: z.string().trim().min(1).max(120),
  isActive: z.boolean().optional(),
});
export type CreateProductBrandDto = z.infer<typeof createProductBrandSchema>;

export const updateProductBrandSchema = updateOf(createProductBrandSchema.partial());
export type UpdateProductBrandDto = z.infer<typeof updateProductBrandSchema>;
