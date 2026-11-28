import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type { GoodsReceipt, GoodsReceiptStatus } from '../../domain/goods-receipt.entity';

export interface CreateGoodsReceiptRow {
  receiptNumber: string;
  purchaseOrderId: string;
  warehouseId: string;
  receivedDate: string | null;
  exchangeRate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  sourcePurchaseInvoiceId?: string | null;
}

export interface GoodsReceiptRepository {
  list(db: Kysely<TenantDatabase>): Promise<GoodsReceipt[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<GoodsReceipt & { purchaseOrderNumber: string; supplierName: string; warehouseName: string }>>;
  /** Receipts a purchase invoice made for itself (direct invoicing). */
  listBySourcePurchaseInvoiceId(db: Kysely<TenantDatabase>, purchaseInvoiceId: string): Promise<GoodsReceipt[]>;
  listByPurchaseOrderId(db: Kysely<TenantDatabase>, purchaseOrderId: string): Promise<GoodsReceipt[]>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<GoodsReceipt | null>;
  create(db: Kysely<TenantDatabase>, input: CreateGoodsReceiptRow): Promise<GoodsReceipt>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: GoodsReceiptStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: GoodsReceiptStatus | GoodsReceiptStatus[],
  ): Promise<GoodsReceipt | null>;
  setExchangeRate(db: Kysely<TenantDatabase>, id: string, rate: string): Promise<void>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const GOODS_RECEIPT_REPOSITORY = Symbol('GOODS_RECEIPT_REPOSITORY');
