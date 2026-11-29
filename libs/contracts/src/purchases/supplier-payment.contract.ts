import { z } from 'zod';
import { moneySchema, positiveMoneySchema, nonNegativeMoneySchema } from '../inventory/money.contract';
import { paymentMethodSchema, paymentVoidSchema } from '../sales/payment-received.contract';

/** Supplier Payments — the Purchases mirror of Sales' Payments Received (migration 0090). */
/** 'bounced' (migration 0156, gap #46): our cheque was refused by the bank — the payment no longer counts. */
export const supplierPaymentStatusSchema = z.enum(['draft', 'posted', 'cancelled', 'voided', 'bounced']);
export type SupplierPaymentStatusDto = z.infer<typeof supplierPaymentStatusSchema>;

export const supplierPaymentAllocationSchema = z.object({
  id: z.string().uuid(),
  supplierPaymentId: z.string().uuid(),
  purchaseInvoiceId: z.string().uuid(),
  /** What the allocation settles on the invoice: cash + settlementDiscount. */
  allocatedAmount: moneySchema,
  /** Migration 0151: the early-payment discount part («خصم مكتسب»). */
  settlementDiscount: moneySchema.optional(),
  createdAt: z.coerce.date(),
});
export type SupplierPaymentAllocationDto = z.infer<typeof supplierPaymentAllocationSchema>;

export const supplierPaymentSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.string().uuid().nullable().optional(),
  id: z.string().uuid(),
  paymentNumber: z.string().min(1),
  supplierId: z.string().uuid(),
  status: supplierPaymentStatusSchema,
  paymentDate: z.string().nullable(),
  paymentMethod: paymentMethodSchema,
  referenceNumber: z.string().nullable(),
  amount: moneySchema,
  /** Migration 0151: Σ of the allocations' settlement discounts. */
  settlementDiscount: moneySchema.optional(),
  /** Bank account the payment was made from (null = cash, or the default bank account). */
  treasuryId: z.string().uuid().nullable(),
  /** Our own cheque (payment method 'check'); null otherwise. */
  cheque: z
    .object({ number: z.string().nullable(), bank: z.string().nullable(), dueDate: z.string().nullable(), status: z.enum(['issued', 'cleared', 'bounced']).nullable(), statusDate: z.string().nullable() })
    .nullable()
    .default(null),
  /** The customer cheque endorsed over as this payment. */
  endorsedChequeId: z.string().uuid().nullable().default(null),
  /** Migration 0141: set once the posted payment was voided. */
  voided: paymentVoidSchema.nullable().default(null),
  notes: z.string().nullable(),
  customFields: z.record(z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  /** Paged list only (gap #59). */
  supplierName: z.string().optional(),
});
export type SupplierPaymentDto = z.infer<typeof supplierPaymentSchema>;

export const supplierPaymentWithAllocationsSchema = supplierPaymentSchema.extend({
  allocations: z.array(supplierPaymentAllocationSchema),
  unallocatedAmount: moneySchema,
});
export type SupplierPaymentWithAllocationsDto = z.infer<typeof supplierPaymentWithAllocationsSchema>;

/** Allocating more of a posted payment: cash only. */
export const allocateSupplierPaymentLineSchema = z.object({
  purchaseInvoiceId: z.string().uuid(),
  allocatedAmount: positiveMoneySchema,
});

/** On a new payment an allocation may include an early-payment discount (inside allocatedAmount, migration 0151). */
export const createSupplierPaymentAllocationSchema = allocateSupplierPaymentLineSchema.extend({
  settlementDiscount: nonNegativeMoneySchema.optional(),
});
export type CreateSupplierPaymentAllocationDto = z.infer<typeof createSupplierPaymentAllocationSchema>;

export const createSupplierPaymentSchema = z.object({
  supplierId: z.string().uuid(),
  amount: positiveMoneySchema,
  paymentMethod: paymentMethodSchema,
  paymentDate: z.string().nullable().optional(),
  referenceNumber: z.string().nullable().optional(),
  allocations: z.array(createSupplierPaymentAllocationSchema).optional(),
  treasuryId: z.string().uuid().nullable().optional(),
  /** Our own cheque — required when paymentMethod is 'check' and no cheque is endorsed. */
  cheque: z
    .object({ number: z.string().trim().min(1).max(60), bank: z.string().trim().max(120).nullable().optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
    .nullable()
    .optional(),
  /** Pay with a customer cheque in hand (تظهير); the amount must equal the cheque. */
  endorsedChequeId: z.string().uuid().nullable().optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.unknown()).optional(),
});
export type CreateSupplierPaymentDto = z.infer<typeof createSupplierPaymentSchema>;

export const allocateSupplierPaymentSchema = z.object({
  allocations: z.array(allocateSupplierPaymentLineSchema).min(1),
});
export type AllocateSupplierPaymentDto = z.infer<typeof allocateSupplierPaymentSchema>;

/** One posted purchase invoice of a supplier with what is still owed on it (GET /supplier-payments/outstanding-invoices). */
export const supplierOutstandingInvoiceSchema = z.object({
  purchaseInvoiceId: z.string().uuid(),
  invoiceNumber: z.string().min(1),
  supplierInvoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  totalAmount: moneySchema,
  paidAmount: moneySchema,
  outstandingAmount: moneySchema,
});
export type SupplierOutstandingInvoiceDto = z.infer<typeof supplierOutstandingInvoiceSchema>;

/** An issued cheque (أوراق دفع) for the cheques screen. */
export const issuedChequeSchema = z.object({
  id: z.string().uuid(),
  paymentNumber: z.string(),
  paymentDate: z.string().nullable(),
  supplierId: z.string().uuid(),
  supplierName: z.string(),
  chequeNumber: z.string().nullable(),
  bank: z.string().nullable(),
  dueDate: z.string().nullable(),
  status: z.enum(['issued', 'cleared', 'bounced']),
  statusDate: z.string().nullable(),
  amount: moneySchema,
  treasuryName: z.string().nullable(),
});
export type IssuedChequeDto = z.infer<typeof issuedChequeSchema>;
