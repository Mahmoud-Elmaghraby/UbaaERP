import { z } from 'zod';

export const rfqStatusSchema = z.enum(['draft', 'sent', 'closed', 'cancelled']);
export type RfqStatusDto = z.infer<typeof rfqStatusSchema>;

export const rfqLineSchema = z.object({
  id: z.guid(),
  rfqId: z.guid(),
  productVariantId: z.guid(),
  quantity: z.number().positive(),
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type RfqLineDto = z.infer<typeof rfqLineSchema>;

export const rfqSchema = z.object({
  id: z.guid(),
  rfqNumber: z.string().min(1),
  sourceRequisitionId: z.guid().nullable(),
  status: rfqStatusSchema,
  notes: z.string().nullable(),
  customFields: z.record(z.string(), z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  /** Paged list only (gap #59). */
  requisitionNumber: z.string().nullable().optional(),
});
export type RfqDto = z.infer<typeof rfqSchema>;

export const rfqWithDetailsSchema = rfqSchema.extend({
  lines: z.array(rfqLineSchema),
  supplierIds: z.array(z.guid()),
});
export type RfqWithDetailsDto = z.infer<typeof rfqWithDetailsSchema>;

export const createRfqLineSchema = z.object({
  productVariantId: z.guid(),
  quantity: z.number().positive(),
  notes: z.string().nullable().optional(),
});
export type CreateRfqLineDto = z.infer<typeof createRfqLineSchema>;

export const createRfqSchema = z.object({
  sourceRequisitionId: z.guid().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  lines: z.array(createRfqLineSchema).min(1),
  supplierIds: z.array(z.guid()).min(1),
});
export type CreateRfqDto = z.infer<typeof createRfqSchema>;

export const updateRfqSchema = z.object({
  notes: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  lines: z.array(createRfqLineSchema).min(1).optional(),
  supplierIds: z.array(z.guid()).min(1).optional(),
});
export type UpdateRfqDto = z.infer<typeof updateRfqSchema>;
