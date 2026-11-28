import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { Quotation, QuotationStatus } from '../../domain/quotation.entity';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

export interface CreateQuotationRow {
  /** Migration 0130: the branch; derived from its warehouse / treasury / parent document when omitted. */
  branchId?: string | null;
  quotationNumber: string;
  customerId: string;
  validUntilDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
}

export interface UpdateQuotationRow {
  validUntilDate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

export interface QuotationRepository {
  list(db: Kysely<TenantDatabase>): Promise<Quotation[]>;
  /** One page of the list, filtered and scoped in SQL, with the customer's name (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Quotation & { customerName: string }>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<Quotation | null>;
  create(db: Kysely<TenantDatabase>, input: CreateQuotationRow): Promise<Quotation>;
  update(db: Kysely<TenantDatabase>, id: string, input: UpdateQuotationRow): Promise<Quotation | null>;
  updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: QuotationStatus,
    /** Only when the row is still in (one of) this status — a concurrent change makes it return null. */
    expectedStatus?: QuotationStatus | QuotationStatus[],
  ): Promise<Quotation | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const QUOTATION_REPOSITORY = Symbol('QUOTATION_REPOSITORY');
