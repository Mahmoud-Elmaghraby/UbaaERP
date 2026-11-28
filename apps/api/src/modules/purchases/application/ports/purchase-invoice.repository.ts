import type { Discountable } from '../../../../shared/pricing/document-discounts';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { PurchaseInvoice, PurchaseInvoiceStatus } from '../../domain/purchase-invoice.entity';

export interface CreatePurchaseInvoiceRow extends Discountable {
  /** The lines' currency (migration 0151). */
  currency: string;
  /** Migration 0130: the branch; derived from its warehouse / treasury / parent document when omitted. */
  branchId?: string | null;
  invoiceNumber: string;
  supplierInvoiceNumber: string | null;
  purchaseOrderId: string;
  invoiceDate: string | null;
  dueDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  pricesIncludeTax?: boolean;
}

export interface PurchaseInvoiceRepository {
  list(db: Kysely<TenantDatabase>): Promise<PurchaseInvoice[]>;
  listByPurchaseOrderId(db: Kysely<TenantDatabase>, purchaseOrderId: string): Promise<PurchaseInvoice[]>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseInvoice | null>;
  /** Posted invoices whose purchase order belongs to the given supplier (oldest first) — supplier payment allocation. */
  listPostedBySupplierId(db: Kysely<TenantDatabase>, supplierId: string): Promise<PurchaseInvoice[]>;
  create(db: Kysely<TenantDatabase>, input: CreatePurchaseInvoiceRow): Promise<PurchaseInvoice>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: PurchaseInvoiceStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: PurchaseInvoiceStatus | PurchaseInvoiceStatus[],
  ): Promise<PurchaseInvoice | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
  /** A draft's temporary reference, `DRAFT-000123` (migration 0152): the official number comes at posting (gap #73). */
  nextDraftNumber(db: Kysely<TenantDatabase>): Promise<string>;
  /** Rewrites a draft's header (gap #73): only while it is still a draft — null otherwise. */
  updateDraft(db: Kysely<TenantDatabase>, id: string, input: UpdatePurchaseInvoiceDraftRow): Promise<PurchaseInvoice | null>;
  /** Gives a draft being posted its official number (gap #73). */
  setInvoiceNumber(db: Kysely<TenantDatabase>, id: string, invoiceNumber: string): Promise<void>;
}

/** Every header field an edit of a draft can change; the number, order and status are not among them. */
export type UpdatePurchaseInvoiceDraftRow = Omit<CreatePurchaseInvoiceRow, 'invoiceNumber' | 'purchaseOrderId'> & {
  /** The (direct invoice's own) order: its branch is the invoice's. */
  purchaseOrderId: string;
};

export const PURCHASE_INVOICE_REPOSITORY = Symbol('PURCHASE_INVOICE_REPOSITORY');
