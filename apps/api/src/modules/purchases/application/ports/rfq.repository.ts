import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type { Rfq, RfqStatus } from '../../domain/rfq.entity';

export interface CreateRfqRow {
  rfqNumber: string;
  sourceRequisitionId: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
}

export interface UpdateRfqRow {
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

export interface RfqRepository {
  list(db: Kysely<TenantDatabase>): Promise<Rfq[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Rfq & { requisitionNumber: string | null }>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<Rfq | null>;
  create(db: Kysely<TenantDatabase>, input: CreateRfqRow): Promise<Rfq>;
  update(db: Kysely<TenantDatabase>, id: string, input: UpdateRfqRow): Promise<Rfq | null>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: RfqStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: RfqStatus | RfqStatus[],
  ): Promise<Rfq | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const RFQ_REPOSITORY = Symbol('RFQ_REPOSITORY');
