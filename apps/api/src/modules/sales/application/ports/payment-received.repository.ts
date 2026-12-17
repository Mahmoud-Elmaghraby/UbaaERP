import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  PaymentReceived,
  PaymentReceivedStatus,
  PaymentMethod,
} from '../../domain/payment-received.entity';

export interface CreatePaymentReceivedRow {
  /** Migration 0130: the branch; derived from its warehouse / treasury / parent document when omitted. */
  branchId?: string | null;
  paymentNumber: string;
  customerId: string;
  paymentDate: string | null;
  paymentMethod: PaymentMethod;
  referenceNumber: string | null;
  amount: Money;
  /** Migration 0135 — defaults to zero. */
  settlementDiscount?: Money;
  notes: string | null;
  customFields: Record<string, unknown>;
  posSessionId: string | null;
  treasuryId: string | null;
  /** Migration 0175 (gap #95). */
  collectedByRepId: string | null;
  cheque?: { number: string; bank?: string | null; dueDate: string } | null;
}

export interface PaymentReceivedRepository {
  list(db: Kysely<TenantDatabase>): Promise<PaymentReceived[]>;
  listByCustomerId(db: Kysely<TenantDatabase>, customerId: string): Promise<PaymentReceived[]>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<PaymentReceived | null>;
  create(db: Kysely<TenantDatabase>, input: CreatePaymentReceivedRow): Promise<PaymentReceived>;
  /** Gap #95: who collected it; null when the receipt doesn't exist. */
  setCollector(db: Kysely<TenantDatabase>, id: string, repId: string | null): Promise<PaymentReceived | null>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: PaymentReceivedStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: PaymentReceivedStatus | PaymentReceivedStatus[],
  ): Promise<PaymentReceived | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const PAYMENT_RECEIVED_REPOSITORY = Symbol('PAYMENT_RECEIVED_REPOSITORY');
