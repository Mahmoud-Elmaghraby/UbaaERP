import type { Kysely } from 'kysely';
import type { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DiscountType, SalesOrder, SalesOrderOrigin, SalesOrderStatus } from '../../domain/sales-order.entity';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

export interface CreateSalesOrderRow {
  /** Migration 0130: the branch; derived from its warehouse / treasury / parent document when omitted. */
  branchId?: string | null;
  soNumber: string;
  customerId: string;
  sourceQuotationId: string | null;
  /** The order's own lines' currency (assertSingleCurrency-validated by the caller) — see sales-order.entity.ts's own comment on why the header stores this. */
  currency: string;
  discountType: DiscountType | null;
  discountPercentage: number | null;
  discountFixedAmount: Money | null;
  salesRepId: string | null;
  /** Migration 0173. */
  warehouseId: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  /** Migration 0171: where the order came from (omitted = typed in the ERP). */
  origin?: SalesOrderOrigin | null;
}

export interface UpdateSalesOrderRow {
  notes?: string | null;
  customFields?: Record<string, unknown>;
  discountType?: DiscountType | null;
  discountPercentage?: number | null;
  discountFixedAmount?: Money | null;
  salesRepId?: string | null;
  warehouseId?: string | null;
}

export interface SalesOrderRepository {
  list(db: Kysely<TenantDatabase>): Promise<SalesOrder[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<SalesOrder & { customerName: string; invoicedMinorUnits: string }>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<SalesOrder | null>;
  create(db: Kysely<TenantDatabase>, input: CreateSalesOrderRow): Promise<SalesOrder>;
  update(db: Kysely<TenantDatabase>, id: string, input: UpdateSalesOrderRow): Promise<SalesOrder | null>;
  /** Migration 0173 (gap #90): «close the rest»; null when it was closed meanwhile. */
  markClosed(db: Kysely<TenantDatabase>, id: string, input: { userId: string | null; reason: string }): Promise<SalesOrder | null>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: SalesOrderStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: SalesOrderStatus | SalesOrderStatus[],
  ): Promise<SalesOrder | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const SALES_ORDER_REPOSITORY = Symbol('SALES_ORDER_REPOSITORY');
