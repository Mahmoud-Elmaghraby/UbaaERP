import { z } from 'zod';
import { moneySchema, nonNegativeMoneySchema, positiveMoneySchema } from '../inventory/money.contract';

/** Migration 0141: a posted payment voided by a reversing entry (#87 / #69). */
export const paymentVoidSchema = z.object({
  date: z.string(),
  reason: z.string(),
  at: z.coerce.date().nullable(),
  by: z.guid().nullable(),
});
export type PaymentVoidDto = z.infer<typeof paymentVoidSchema>;

/** Body of POST …/:id/void. The date defaults to today; it must be on or after the payment date. */
export const voidPaymentSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
export type VoidPaymentDto = z.infer<typeof voidPaymentSchema>;

export const paymentReceivedStatusSchema = z.enum(['draft', 'posted', 'cancelled', 'bounced', 'voided']);
export type PaymentReceivedStatusDto = z.infer<typeof paymentReceivedStatusSchema>;

export const paymentMethodSchema = z.enum(['cash', 'bank_transfer', 'check', 'card', 'other']);
export type PaymentMethodDto = z.infer<typeof paymentMethodSchema>;

export const paymentAllocationSchema = z.object({
  id: z.guid(),
  paymentReceivedId: z.guid(),
  salesInvoiceId: z.guid(),
  /** Cash + settlement discount settled on the invoice. */
  allocatedAmount: moneySchema,
  /** Migration 0135: part of allocatedAmount given as a settlement (early-payment) discount. */
  settlementDiscount: moneySchema.optional(),
  createdAt: z.coerce.date(),
});
export type PaymentAllocationDto = z.infer<typeof paymentAllocationSchema>;

export const paymentReceivedSchema = z.object({
  /** Migration 0130: the branch it belongs to. */
  branchId: z.guid().nullable().optional(),
  id: z.guid(),
  paymentNumber: z.string().min(1),
  customerId: z.guid(),
  status: paymentReceivedStatusSchema,
  paymentDate: z.string().nullable(),
  paymentMethod: paymentMethodSchema,
  referenceNumber: z.string().nullable(),
  amount: moneySchema,
  /** Migration 0135: settlement discount given with the receipt (no cash; Σ of its allocations'). */
  settlementDiscount: moneySchema.optional(),
  notes: z.string().nullable(),
  customFields: z.record(z.string(), z.unknown()),
  /** Migration 0060 — set when this payment was recorded within a POS cash session (Stage 3 checkout); read-only, never accepted on create. */
  posSessionId: z.guid().nullable(),
  /** Bank account a non-cash receipt was deposited to (null = cash, or the default bank account). */
  treasuryId: z.guid().nullable(),
  /** Migration 0175 (gap #95): the rep who collected the money; null = nobody. */
  collectedByRepId: z.guid().nullable().default(null),
  /** The collector's name (on a single receipt; absent elsewhere). */
  collectedByRepName: z.string().nullable().optional(),
  /** Cheque receipts (payment method 'check'); null otherwise. */
  cheque: z
    .object({
      number: z.string().nullable(),
      bank: z.string().nullable(),
      dueDate: z.string().nullable(),
      status: z.enum(['in_hand', 'collected', 'bounced', 'endorsed']).nullable(),
      statusDate: z.string().nullable(),
      endorsedToPaymentId: z.guid().nullable(),
    })
    .nullable()
    .default(null),
  /** Migration 0141: set once the posted payment was voided. */
  voided: paymentVoidSchema.nullable().default(null),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type PaymentReceivedDto = z.infer<typeof paymentReceivedSchema>;

export const paymentReceivedWithAllocationsSchema = paymentReceivedSchema.extend({
  allocations: z.array(paymentAllocationSchema),
  unallocatedAmount: moneySchema,
});
export type PaymentReceivedWithAllocationsDto = z.infer<typeof paymentReceivedWithAllocationsSchema>;

export const createPaymentAllocationSchema = z.object({
  salesInvoiceId: z.guid(),
  allocatedAmount: positiveMoneySchema,
});
export type CreatePaymentAllocationDto = z.infer<typeof createPaymentAllocationSchema>;

/**
 * An allocation given with a new receipt: may carry a settlement (early-payment) discount
 * (migration 0135) — allocatedAmount is what it settles on the invoice (cash + discount).
 */
export const createReceiptAllocationSchema = createPaymentAllocationSchema.extend({
  settlementDiscount: nonNegativeMoneySchema.optional(),
});
export type CreateReceiptAllocationDto = z.infer<typeof createReceiptAllocationSchema>;

export const createPaymentReceivedSchema = z.object({
  customerId: z.guid(),
  amount: positiveMoneySchema,
  paymentMethod: paymentMethodSchema,
  paymentDate: z.string().nullable().optional(),
  referenceNumber: z.string().nullable().optional(),
  allocations: z.array(createReceiptAllocationSchema).optional(),
  treasuryId: z.guid().nullable().optional(),
  /** Gap #95: who collected it — omitted = the user's own rep, else the customer's rep; null = nobody. */
  collectedByRepId: z.guid().nullable().optional(),
  /** Required when paymentMethod is 'check'. */
  cheque: z
    .object({ number: z.string().trim().min(1).max(60), bank: z.string().trim().max(120).nullable().optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
    .nullable()
    .optional(),
  notes: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});
export type CreatePaymentReceivedDto = z.infer<typeof createPaymentReceivedSchema>;

export const allocatePaymentReceivedSchema = z.object({
  allocations: z.array(createPaymentAllocationSchema).min(1),
});
export type AllocatePaymentReceivedDto = z.infer<typeof allocatePaymentReceivedSchema>;

/** Gap #95: change who collected a receipt (null = nobody). */
export const setPaymentCollectorSchema = z.object({ salesRepId: z.guid().nullable() });
export type SetPaymentCollectorDto = z.infer<typeof setPaymentCollectorSchema>;

/**
 * A row of the receipts register: a payment with its customer name and how
 * much of it is allocated to invoices / still unallocated. With
 * ?salesInvoiceId= only the payments allocated to that invoice are listed and
 * `allocatedToInvoiceMinorUnits` is what each applied to it.
 */
export const paymentReceivedRegisterRowSchema = z.object({
  id: z.guid(),
  /** Migration 0130. */
  branchId: z.guid().nullable().optional(),
  paymentNumber: z.string(),
  status: paymentReceivedStatusSchema,
  paymentDate: z.string().nullable(),
  paymentMethod: paymentMethodSchema,
  referenceNumber: z.string().nullable(),
  customerId: z.guid(),
  customerName: z.string(),
  currency: z.string(),
  amountMinorUnits: z.string(),
  allocatedMinorUnits: z.string(),
  unallocatedMinorUnits: z.string(),
  allocatedToInvoiceMinorUnits: z.string().nullable(),
  /** Migration 0175 (gap #95): who collected it. */
  collectedByRepId: z.guid().nullable().default(null),
  collectedByRepName: z.string().nullable().default(null),
  createdAt: z.coerce.date(),
});
export type PaymentReceivedRegisterRowDto = z.infer<typeof paymentReceivedRegisterRowSchema>;

/** A received cheque (أوراق قبض) for the cheques screen. */
export const receivedChequeSchema = z.object({
  id: z.guid(),
  paymentNumber: z.string(),
  paymentDate: z.string().nullable(),
  customerId: z.guid(),
  customerName: z.string(),
  chequeNumber: z.string().nullable(),
  bank: z.string().nullable(),
  dueDate: z.string().nullable(),
  status: z.enum(['in_hand', 'collected', 'bounced', 'endorsed']),
  statusDate: z.string().nullable(),
  amount: moneySchema,
  /** The bank it was collected into. */
  treasuryName: z.string().nullable(),
  endorsedToPaymentId: z.guid().nullable(),
  endorsedToSupplierName: z.string().nullable(),
});
export type ReceivedChequeDto = z.infer<typeof receivedChequeSchema>;

export const collectChequeSchema = z.object({
  treasuryId: z.guid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
export type CollectChequeDto = z.infer<typeof collectChequeSchema>;

export const chequeDateSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() });
export type ChequeDateDto = z.infer<typeof chequeDateSchema>;

/**
 * Gap #46 (migration 0156): undoing a collection / clearing, re-presenting a bounced cheque, bouncing an issued one —
 * dated (default today) and with a reason, kept in the cheque's history.
 */
export const chequeCorrectionSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  reason: z.string().trim().min(1).max(500),
});
export type ChequeCorrectionDto = z.infer<typeof chequeCorrectionSchema>;

/** Gap #46: fixing a cheque's number / bank / due date while it is in hand (received) or issued. Audited. */
export const updateChequeDetailsSchema = z
  .object({
    number: z.string().trim().min(1).max(60).optional(),
    bank: z.string().trim().max(120).nullable().optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .refine((v) => v.number !== undefined || v.bank !== undefined || v.dueDate !== undefined, { message: 'nothing to change' });
export type UpdateChequeDetailsDto = z.infer<typeof updateChequeDetailsSchema>;

/** One step of a cheque's life (migration 0156), oldest first. */
export const chequeHistoryEventSchema = z.object({
  id: z.guid(),
  action: z.enum(['collected', 'collection_reversed', 'bounced', 'represented', 'cleared', 'clearing_reversed', 'details_changed']),
  date: z.string(),
  treasuryName: z.string().nullable(),
  reason: z.string().nullable(),
  /** details_changed: { field: { from, to } }. */
  details: z.record(z.string(), z.unknown()).nullable(),
  userName: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type ChequeHistoryEventDto = z.infer<typeof chequeHistoryEventSchema>;

/**
 * «Collect now» (migration 0158 design, 2026-11-30): POST /sales-invoices/:id/post may take the money with the
 * invoice — in full or in part, cash / bank / card or a cheque, the rest stays on account. A receipt allocated to
 * the invoice is created and posted in the same transaction as the posting. Like Odoo's van-sales sessions and the
 * DSD apps, which take payment with the invoice. A van sale's cash goes to the van rep's own box (his custody).
 */
export const collectNowSchema = createPaymentReceivedSchema
  .pick({ amount: true, paymentMethod: true, treasuryId: true, referenceNumber: true, cheque: true })
  .strict();
export type CollectNowDto = z.infer<typeof collectNowSchema>;

export const postSalesInvoiceSchema = z
  .object({
    collect: collectNowSchema.optional(),
    /** W1: why the user goes past a credit block (limit or overdue invoices) with the override right. */
    creditOverrideReason: z.string().trim().max(500).optional(),
  })
  .optional();
export type PostSalesInvoiceDto = z.infer<typeof postSalesInvoiceSchema>;
