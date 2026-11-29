import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type { PurchaseReturn, PurchaseReturnStatus } from '../../domain/purchase-return.entity';

export interface CreatePurchaseReturnRow {
  /** Migration 0130: the branch; derived from its warehouse / treasury / parent document when omitted. */
  branchId?: string | null;
  returnNumber: string;
  goodsReceiptId: string | null;
  supplierId: string;
  warehouseId: string;
  sourcePurchaseInvoiceId: string | null;
  sourceLocation?: 'stock' | 'damaged';
  returnDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
}

export interface PurchaseReturnRepository {
  list(db: Kysely<TenantDatabase>): Promise<PurchaseReturn[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<PurchaseReturn & { receiptNumber: string; supplierName: string; currency: string | null; totalMinorUnits: string | null }>>;
  /** Returns with any line on this receipt (a return may span several receipts, gap #72). */
  listByGoodsReceiptId(db: Kysely<TenantDatabase>, goodsReceiptId: string): Promise<PurchaseReturn[]>;
  /** Rewrites a draft's header (gap #72): only while it is still a draft — null otherwise. */
  updateDraft(db: Kysely<TenantDatabase>, id: string, input: Omit<CreatePurchaseReturnRow, 'returnNumber'>): Promise<PurchaseReturn | null>;
  /** A draft's temporary reference (migration 0153); the official number comes at confirmation. */
  nextDraftNumber(db: Kysely<TenantDatabase>): Promise<string>;
  setReturnNumber(db: Kysely<TenantDatabase>, id: string, returnNumber: string): Promise<void>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseReturn | null>;
  create(db: Kysely<TenantDatabase>, input: CreatePurchaseReturnRow): Promise<PurchaseReturn>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: PurchaseReturnStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: PurchaseReturnStatus | PurchaseReturnStatus[],
  ): Promise<PurchaseReturn | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const PURCHASE_RETURN_REPOSITORY = Symbol('PURCHASE_RETURN_REPOSITORY');
