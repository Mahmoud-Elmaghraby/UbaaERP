import { z } from 'zod';
import { updateOf } from '../common/update-schema';

export const branchSchema = z.object({
  id: z.guid(),
  name: z.string().min(1),
  code: z.string().min(1),
  address: z.string().nullable(),
  isActive: z.boolean(),
  /** The one main branch (migration 0130): where everything unplaced belongs. */
  isMain: z.boolean(),
  customFields: z.record(z.string(), z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type BranchDto = z.infer<typeof branchSchema>;

export const createBranchSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1),
  address: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});
export type CreateBranchDto = z.infer<typeof createBranchSchema>;

export const updateBranchSchema = updateOf(createBranchSchema.partial());
export type UpdateBranchDto = z.infer<typeof updateBranchSchema>;
