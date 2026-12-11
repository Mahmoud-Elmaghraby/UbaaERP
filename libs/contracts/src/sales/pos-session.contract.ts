import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';

export const posSessionStatusSchema = z.enum(['open', 'closed']);
export type PosSessionStatusDto = z.infer<typeof posSessionStatusSchema>;

export const posSessionSchema = z.object({
  id: z.guid(),
  cashierUserId: z.guid(),
  status: posSessionStatusSchema,
  openingCashAmount: moneySchema,
  warehouseId: z.guid().nullable(),
  treasuryId: z.guid().nullable(),
  expectedCashAmount: moneySchema.nullable(),
  countedCashAmount: moneySchema.nullable(),
  varianceAmount: moneySchema.nullable(),
  notes: z.string().nullable(),
  openedAt: z.coerce.date(),
  closedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type PosSessionDto = z.infer<typeof posSessionSchema>;

export const openPosSessionSchema = z.object({
  openingCashAmount: moneySchema,
  warehouseId: z.guid(),
  /** The cash box the session collects into; defaults to the main cash box. */
  treasuryId: z.guid().nullable().optional(),
  notes: z.string().nullable().optional(),
});
export type OpenPosSessionDto = z.infer<typeof openPosSessionSchema>;

export const closePosSessionSchema = z.object({
  countedCashAmount: moneySchema,
  notes: z.string().nullable().optional(),
});
export type ClosePosSessionDto = z.infer<typeof closePosSessionSchema>;
