import { z } from 'zod';
import { moneySchema, positiveMoneySchema } from '../inventory/money.contract';
import { lineTaxRuleIdsSchema, lineTaxSchema } from '../settings/tax-rule.contract';
import { paymentVoidSchema } from './payment-received.contract';

/**
 * Financial credit note (إشعار دائن مالي, migration 0142): credit given to a customer after the
 * sale with no goods coming back — a discount / rebate, a price difference, an allowance for
 * damaged goods, a write-off. Lines carry a description, an amount and its taxes; an item is
 * optional and only for analysis (no stock moves). What it settles on the customer's invoices
 * is its allocations; the rest is the customer's credit balance.
 */
export const financialCreditNoteStatusSchema = z.enum(['draft', 'posted', 'cancelled', 'voided']);
export type FinancialCreditNoteStatusDto = z.infer<typeof financialCreditNoteStatusSchema>;

export const financialNoteReasonSchema = z.enum(['discount', 'price_difference', 'damaged_goods', 'write_off', 'other']);
export type FinancialNoteReasonDto = z.infer<typeof financialNoteReasonSchema>;

export const financialCreditNoteLineSchema = z.object({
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
export type FinancialCreditNoteLineDto = z.infer<typeof financialCreditNoteLineSchema>;

export const financialCreditNoteAllocationSchema = z.object({
  id: z.string().uuid(),
  salesInvoiceId: z.string().uuid(),
  invoiceNumber: z.string().nullable(),
  amount: moneySchema,
  createdAt: z.coerce.date(),
});
export type FinancialCreditNoteAllocationDto = z.infer<typeof financialCreditNoteAllocationSchema>;

export const financialCreditNoteSchema = z.object({
  id: z.string().uuid(),
  noteNumber: z.string(),
  customerId: z.string().uuid(),
  customerName: z.string().nullable(),
  branchId: z.string().uuid().nullable(),
  status: financialCreditNoteStatusSchema,
  noteDate: z.string(),
  reason: financialNoteReasonSchema,
  /** The invoice the note was raised for (its default allocation); null = on account. */
  salesInvoiceId: z.string().uuid().nullable(),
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
  lines: z.array(financialCreditNoteLineSchema),
  allocations: z.array(financialCreditNoteAllocationSchema),
  voided: paymentVoidSchema.nullable(),
  postedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type FinancialCreditNoteDto = z.infer<typeof financialCreditNoteSchema>;

/** One row of the list (no lines / allocations). */
export const financialCreditNoteRowSchema = financialCreditNoteSchema.omit({ lines: true, allocations: true });
export type FinancialCreditNoteRowDto = z.infer<typeof financialCreditNoteRowSchema>;

export const createFinancialCreditNoteLineSchema = z.object({
  description: z.string().trim().min(1).max(500),
  productVariantId: z.string().uuid().nullable().optional(),
  costCenterId: z.string().uuid().nullable().optional(),
  amount: positiveMoneySchema,
  /** Omitted = the item's VAT rule, else the linked invoice's taxes; [] = no tax. */
  taxRuleIds: lineTaxRuleIdsSchema,
});
export type CreateFinancialCreditNoteLineDto = z.infer<typeof createFinancialCreditNoteLineSchema>;

export const createFinancialCreditNoteSchema = z.object({
  customerId: z.string().uuid(),
  /** Defaults to today. */
  noteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  reason: financialNoteReasonSchema,
  /** The note is settled against this invoice when posted (up to what is still open on it). */
  salesInvoiceId: z.string().uuid().nullable().optional(),
  pricesIncludeTax: z.boolean().optional(),
  reference: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  lines: z.array(createFinancialCreditNoteLineSchema).min(1).max(200),
});
export type CreateFinancialCreditNoteDto = z.infer<typeof createFinancialCreditNoteSchema>;

export const allocateFinancialCreditNoteSchema = z.object({
  allocations: z
    .array(z.object({ salesInvoiceId: z.string().uuid(), amount: positiveMoneySchema }))
    .min(1)
    .max(200),
});
export type AllocateFinancialCreditNoteDto = z.infer<typeof allocateFinancialCreditNoteSchema>;
