import { z } from 'zod';

/** Customer groups (migration 0135): a group may post its customers' receivables to its own account. */
export const customerGroupSchema = z.object({
  id: z.guid(),
  name: z.string(),
  /** null = the default receivables account of Accounting › Settings. */
  receivableAccountId: z.guid().nullable(),
  receivableAccountName: z.string().nullable(),
  isActive: z.boolean(),
  /** How many customers are in the group. */
  customerCount: z.number().int().nonnegative(),
});
export type CustomerGroupDto = z.infer<typeof customerGroupSchema>;

export const saveCustomerGroupSchema = z.object({
  name: z.string().trim().min(1).max(120),
  receivableAccountId: z.guid().nullable().optional(),
  isActive: z.boolean().optional(),
});
export type SaveCustomerGroupDto = z.infer<typeof saveCustomerGroupSchema>;
