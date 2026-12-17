import { Money } from '@erp-platform/shared-kernel';

/**
 * Payment Received (master doc §10, step 4 — Sales, Stage 6). The last
 * baseline entity in the master document's Sales entity list [مستقر].
 * A ledger-worthy financial document, like Sales Invoices — posting one
 * uses the Outbox Pattern (CLAUDE.md §2.7), not the plain Event Bus.
 * See migration 0046's comment for the full design rationale.
 */
export type PaymentReceivedStatus = 'draft' | 'posted' | 'cancelled' | 'bounced' | 'voided';

export type PaymentMethod = 'cash' | 'bank_transfer' | 'check' | 'card' | 'other';

export interface PaymentAllocation {
  id: string;
  paymentReceivedId: string;
  salesInvoiceId: string;
  /** What the allocation settles on the invoice: cash + settlementDiscount. */
  allocatedAmount: Money;
  /** Migration 0135: the part of allocatedAmount that is a settlement (early-payment) discount, not cash. */
  settlementDiscount: Money;
  createdAt: Date;
}

export interface PaymentReceived {
  /** Migration 0130: the branch it belongs to. */
  branchId: string | null;
  id: string;
  paymentNumber: string;
  customerId: string;
  status: PaymentReceivedStatus;
  paymentDate: string | null;
  paymentMethod: PaymentMethod;
  referenceNumber: string | null;
  amount: Money;
  /** Migration 0135: settlement discount given with this receipt (Σ of its allocations'); no cash. */
  settlementDiscount: Money;
  notes: string | null;
  customFields: Record<string, unknown>;
  /** Migration 0060 — set when this payment was recorded within a POS cash session (Stage 3 checkout); null otherwise. */
  posSessionId: string | null;
  /** Migration 0089 — bank account a non-cash receipt was deposited to; null = cash / default bank. */
  treasuryId: string | null;
  /** Migration 0175 (gap #95): the rep who collected the money; null = nobody. */
  collectedByRepId: string | null;
  /** Migration 0112 — a cheque receipt (payment method 'check'). */
  cheque: PaymentCheque | null;
  /** Migration 0141: set once a posted payment is voided (reversing entry on `date`). */
  voided: PaymentVoid | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ReceivedChequeStatus = 'in_hand' | 'collected' | 'bounced' | 'endorsed';

export interface PaymentCheque {
  number: string | null;
  bank: string | null;
  dueDate: string | null;
  /** null while the receipt is a draft. */
  status: ReceivedChequeStatus | null;
  statusDate: string | null;
  /** The supplier payment it was endorsed to. */
  endorsedToPaymentId: string | null;
}

export interface PaymentReceivedWithAllocations extends PaymentReceived {
  allocations: PaymentAllocation[];
  /** Derived, never stored: amount - sum(allocations). A positive remainder is unapplied on-account credit. */
  unallocatedAmount: Money;
}

export interface CreatePaymentAllocationInput {
  salesInvoiceId: string;
  /** Cash + settlement discount settled on the invoice. */
  allocatedAmount: Money;
  /** Migration 0135: part of allocatedAmount given as a settlement discount (default zero). */
  settlementDiscount?: Money;
}

/**
 * allocations is optional and can be a strict subset of `amount` — a
 * payment can be recorded with zero allocations (pure on-account
 * credit) or partially allocated, with the remainder left unapplied.
 */
export interface CreatePaymentReceivedInput {
  customerId: string;
  amount: Money;
  paymentMethod: PaymentMethod;
  paymentDate?: string | null;
  referenceNumber?: string | null;
  allocations?: CreatePaymentAllocationInput[];
  notes?: string | null;
  customFields?: Record<string, unknown>;
  /** Set by PosSalesService.checkout() (Stage 3) to tag this payment as belonging to a POS cash session; omitted/undefined for every non-POS payment. */
  posSessionId?: string | null;
  treasuryId?: string | null;
  /** Gap #95: omitted = the acting user's rep, else the customer's rep; null = nobody. */
  collectedByRepId?: string | null;
  /** The acting user (gap #104: the treasury must be one they may use); absent for system-made documents. */
  actorUserId?: string | null;
  /** Cheque details when paymentMethod is 'check'. */
  cheque?: { number: string; bank?: string | null; dueDate: string } | null;
}

/** The cash left to allocate: amount − Σ (allocated − settlement discount) — a discount settles without cash. */
export function calculateUnallocatedAmount(
  amount: Money,
  allocations: { allocatedAmount: Money; settlementDiscount?: Money }[],
): Money {
  return allocations.reduce(
    (remaining, allocation) => remaining.subtract(cashPart(allocation)),
    amount,
  );
}

/** The cash part of an allocation (allocated − settlement discount). */
export function cashPart(allocation: { allocatedAmount: Money; settlementDiscount?: Money }): Money {
  return allocation.settlementDiscount ? allocation.allocatedAmount.subtract(allocation.settlementDiscount) : allocation.allocatedAmount;
}

/**
 * The settlement discount as a percentage of the settled invoices' totals (migration 0135) —
 * compared with 'sales.maxDiscountPercent'. Invoices without a discount don't count.
 */
export function settlementDiscountPercent(lines: { discountMinor: bigint; invoiceTotalMinor: bigint }[]): number {
  let discount = 0n;
  let base = 0n;
  for (const line of lines) {
    if (line.discountMinor <= 0n) continue;
    discount += line.discountMinor;
    base += line.invoiceTotalMinor;
  }
  if (discount === 0n) return 0;
  if (base <= 0n) return 100;
  return Number((discount * 10_000n) / base) / 100;
}

/** Migration 0141: how a posted payment was voided (#87 / #69). */
export interface PaymentVoid {
  date: string;
  reason: string;
  at: Date | null;
  by: string | null;
}
