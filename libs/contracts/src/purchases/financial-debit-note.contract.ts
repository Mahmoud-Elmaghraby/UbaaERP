import { z } from 'zod';
import { moneySchema, positiveMoneySchema } from '../inventory/money.contract';
import { lineTaxRuleIdsSchema, lineTaxSchema } from '../settings/tax-rule.contract';
import { financialNoteReasonSchema } from '../sales/financial-credit-note.contract';
import { paymentVoidSchema } from '../sales/payment-received.contract';

/**
 * Financial debit note (إشعار مدين مالي, migration 0143): the supplier credits us after the
 * purchase with no goods going back. Purchases mirror of the financial credit note (0142).
 */
export const financialDebitNoteStatusSchema = z.enum(['draft', 'posted', 'cancelled', 'voided']);
export type FinancialDebitNoteStatusDto = z.infer<typeof financialDebitNoteStatusSchema>;

export const financialDebitNoteLineSchema = z.object({
  id: z.string().uuid(),
  lineOrder: z.number().int(),
  description: z.string(),
  productVariantId: z.string().uuid().nullable(),
  costCenterId: z.string().uuid().nullable(),
  /** As entered (gross of VAT / table tax when the note's prices include tax). */
  amount: moneySchema,
  netAmount: moneySchema,
  taxes: z.array(lineTaxSchema),
});
export type FinancialDebitNoteLineDto = z.infer<typeof financialDebitNoteLineSchema>;

export const financialDebitNoteAllocationSchema = z.object({
  id: z.string().uuid(),
  purchaseInvoiceId: z.string().uuid(),
  invoiceNumber: z.string().nullable(),
  amount: moneySchema,
  createdAt: z.coerce.date(),
});
export type FinancialDebitNoteAllocationDto = z.infer<typeof financialDebitNoteAllocationSchema>;

export const financialDebitNoteSchema = z.object({
  id: z.string().uuid(),
  noteNumber: z.string(),
  supplierId: z.string().uuid(),
  supplierName: z.string().nullable(),
  branchId: z.string().uuid().nullable(),
  status: financialDebitNoteStatusSchema,
  noteDate: z.string(),
  reason: financialNoteReasonSchema,
  /** The invoice the note was raised for (its default allocation); null = on account. */
  purchaseInvoiceId: z.string().uuid().nullable(),
  currency: z.string(),
  pricesIncludeTax: z.boolean(),
  reference: z.string().nullable(),
  notes: z.string().nullable(),
  netAmount: moneySchema,
  tableTaxAmount: moneySchema,
  vatAmount: moneySchema,
  withholdingAmount: moneySchema,
  totalAmount: moneySchema,
  allocatedAmount: moneySchema,
  unallocatedAmount: moneySchema,
  lines: z.array(financialDebitNoteLineSchema),
  allocations: z.array(financialDebitNoteAllocationSchema),
  voided: paymentVoidSchema.nullable(),
  postedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type FinancialDebitNoteDto = z.infer<typeof financialDebitNoteSchema>;

/** One row of the list (no lines / allocations). */
export const financialDebitNoteRowSchema = financialDebitNoteSchema.omit({ lines: true, allocations: true });
export type FinancialDebitNoteRowDto = z.infer<typeof financialDebitNoteRowSchema>;

export const createFinancialDebitNoteLineSchema = z.object({
  description: z.string().trim().min(1).max(500),
  productVariantId: z.string().uuid().nullable().optional(),
  costCenterId: z.string().uuid().nullable().optional(),
  amount: positiveMoneySchema,
  /** Omitted = the item's VAT rule, else the linked invoice's taxes; [] = no tax. */
  taxRuleIds: lineTaxRuleIdsSchema,
});
export type CreateFinancialDebitNoteLineDto = z.infer<typeof createFinancialDebitNoteLineSchema>;

export const createFinancialDebitNoteSchema = z.object({
  supplierId: z.string().uuid(),
  /** Defaults to today. */
  noteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  reason: financialNoteReasonSchema,
  /** The note is settled against this invoice when posted (up to what is still open on it). */
  purchaseInvoiceId: z.string().uuid().nullable().optional(),
  pricesIncludeTax: z.boolean().optional(),
  reference: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  lines: z.array(createFinancialDebitNoteLineSchema).min(1).max(200),
});
export type CreateFinancialDebitNoteDto = z.infer<typeof createFinancialDebitNoteSchema>;

export const allocateFinancialDebitNoteSchema = z.object({
  allocations: z
    .array(z.object({ purchaseInvoiceId: z.string().uuid(), amount: positiveMoneySchema }))
    .min(1)
    .max(200),
});
export type AllocateFinancialDebitNoteDto = z.infer<typeof allocateFinancialDebitNoteSchema>;
