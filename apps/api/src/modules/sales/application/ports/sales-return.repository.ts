import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { SalesReturn, SalesReturnStatus } from '../../domain/sales-return.entity';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

export interface CreateSalesReturnRow {
  /** Migration 0130: the branch; derived from its warehouse / treasury / parent document when omitted. */
  branchId?: string | null;
  returnNumber: string;
  deliveryId: string;
  returnDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
}

export interface SalesReturnRepository {
  list(db: Kysely<TenantDatabase>): Promise<SalesReturn[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<SalesReturn & { deliveryNumber: string; customerName: string; currency: string | null; totalMinorUnits: string | null }>>;
  listByDeliveryId(db: Kysely<TenantDatabase>, deliveryId: string): Promise<SalesReturn[]>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<SalesReturn | null>;
  create(db: Kysely<TenantDatabase>, input: CreateSalesReturnRow): Promise<SalesReturn>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: SalesReturnStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: SalesReturnStatus | SalesReturnStatus[],
  ): Promise<SalesReturn | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const SALES_RETURN_REPOSITORY = Symbol('SALES_RETURN_REPOSITORY');
