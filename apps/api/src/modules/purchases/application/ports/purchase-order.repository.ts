import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type { Discountable, PurchaseOrder, PurchaseOrderStatus } from '../../domain/purchase-order.entity';

export interface CreatePurchaseOrderRow extends Discountable {
  /** The lines' currency (migration 0151). */
  currency: string;
  /** Migration 0130: the branch; derived from its warehouse / treasury / parent document when omitted. */
  branchId?: string | null;
  poNumber: string;
  supplierId: string;
  sourceQuotationId: string | null;
  expectedDeliveryDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
}

export interface UpdatePurchaseOrderRow {
  /** Only a direct purchase invoice's own order changes supplier / branch, with its draft invoice (gap #73). */
  supplierId?: string;
  branchId?: string | null;
  /** The document discount — replaced as a whole when given (gap #71). */
  discount?: Discountable;
  currency?: string;
  expectedDeliveryDate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

export interface PurchaseOrderRepository {
  list(db: Kysely<TenantDatabase>): Promise<PurchaseOrder[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<PurchaseOrder & { supplierName: string }>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseOrder | null>;
  create(db: Kysely<TenantDatabase>, input: CreatePurchaseOrderRow): Promise<PurchaseOrder>;
  update(
    db: Kysely<TenantDatabase>,
    id: string,
    input: UpdatePurchaseOrderRow,
  ): Promise<PurchaseOrder | null>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: PurchaseOrderStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: PurchaseOrderStatus | PurchaseOrderStatus[],
  ): Promise<PurchaseOrder | null>;
  /** Marks an order as made by a direct purchase invoice for itself (migration 0114). */
  setSourcePurchaseInvoiceId(db: Kysely<TenantDatabase>, id: string, purchaseInvoiceId: string): Promise<void>;
  /** The order a direct purchase invoice made for itself, if any. */
  findBySourcePurchaseInvoiceId(db: Kysely<TenantDatabase>, purchaseInvoiceId: string): Promise<PurchaseOrder | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const PURCHASE_ORDER_REPOSITORY = Symbol('PURCHASE_ORDER_REPOSITORY');
