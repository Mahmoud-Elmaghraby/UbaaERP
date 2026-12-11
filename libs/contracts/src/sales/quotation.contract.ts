import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';

export const quotationStatusSchema = z.enum(['draft', 'sent', 'accepted', 'rejected', 'cancelled']);
export type QuotationStatusDto = z.infer<typeof quotationStatusSchema>;

export const quotationLineSchema = z.object({
  id: z.guid(),
  quotationId: z.guid(),
  productVariantId: z.guid(),
  unitOfMeasureId: z.guid().nullable().default(null),
  unitFactor: z.number().positive().default(1),
  quantity: z.number().positive(),
  unitPrice: moneySchema,
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type QuotationLineDto = z.infer<typeof quotationLineSchema>;

export const quotationSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.guid().nullable().optional(),
  id: z.guid(),
  quotationNumber: z.string().min(1),
  customerId: z.guid(),
  status: quotationStatusSchema,
  validUntilDate: z.string().nullable(),
  notes: z.string().nullable(),
  customFields: z.record(z.string(), z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type QuotationDto = z.infer<typeof quotationSchema>;

export const quotationWithLinesSchema = quotationSchema.extend({
  lines: z.array(quotationLineSchema),
  totalAmount: moneySchema,
});
export type QuotationWithLinesDto = z.infer<typeof quotationWithLinesSchema>;

/** GET /quotations row: the header plus its server-computed total (null only for a
 * quotation with no lines, which the service never allows). */
export const quotationListItemSchema = quotationSchema.extend({
  totalAmount: moneySchema.nullable(),
  /** Set on the paged list (gap #59), so the page needs no customers lookup. */
  customerName: z.string().optional(),
});
export type QuotationListItemDto = z.infer<typeof quotationListItemSchema>;

export const createQuotationLineSchema = z.object({
  productVariantId: z.guid(),
  /** Line unit (carton, sack…); omitted/null = the product's base unit. */
  unitOfMeasureId: z.guid().nullable().optional(),
  quantity: z.number().positive(),
  unitPrice: moneySchema,
  notes: z.string().nullable().optional(),
});
export type CreateQuotationLineDto = z.infer<typeof createQuotationLineSchema>;

export const createQuotationSchema = z.object({
  customerId: z.guid(),
  lines: z.array(createQuotationLineSchema).min(1),
  validUntilDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});
export type CreateQuotationDto = z.infer<typeof createQuotationSchema>;

export const updateQuotationSchema = z.object({
  validUntilDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  lines: z.array(createQuotationLineSchema).min(1).optional(),
});
export type UpdateQuotationDto = z.infer<typeof updateQuotationSchema>;
