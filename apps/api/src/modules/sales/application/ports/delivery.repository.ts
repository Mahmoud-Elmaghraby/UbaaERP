import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { Delivery, DeliveryStatus } from '../../domain/delivery.entity';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

export interface CreateDeliveryRow {
  deliveryNumber: string;
  salesOrderId: string;
  warehouseId: string;
  deliveryDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  sourceSalesInvoiceId?: string | null;
}

export interface DeliveryRepository {
  /** Deliveries a sales invoice made for itself (direct invoicing). */
  listBySourceSalesInvoiceId(db: Kysely<TenantDatabase>, salesInvoiceId: string): Promise<Delivery[]>;
  list(db: Kysely<TenantDatabase>): Promise<Delivery[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Delivery & { salesOrderNumber: string; customerName: string; warehouseName: string }>>;
  listBySalesOrderId(db: Kysely<TenantDatabase>, salesOrderId: string): Promise<Delivery[]>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<Delivery | null>;
  create(db: Kysely<TenantDatabase>, input: CreateDeliveryRow): Promise<Delivery>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: DeliveryStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: DeliveryStatus | DeliveryStatus[],
  ): Promise<Delivery | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const DELIVERY_REPOSITORY = Symbol('DELIVERY_REPOSITORY');
