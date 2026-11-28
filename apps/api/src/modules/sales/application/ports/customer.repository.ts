import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { Customer, CreateCustomerInput, UpdateCustomerInput } from '../../domain/customer.entity';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

export interface CustomerRepository {
  list(db: Kysely<TenantDatabase>): Promise<Customer[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Customer & { salesRepName: string | null }>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<Customer | null>;
  /** The tenant's seeded Walk-in Customer (migration 0063) — at most one row can ever match (partial UNIQUE index). Null only for a tenant provisioned before that migration and never backfilled. */
  findSystemDefault(db: Kysely<TenantDatabase>): Promise<Customer | null>;
  create(db: Kysely<TenantDatabase>, input: CreateCustomerInput & { code: string }): Promise<Customer>;
  update(db: Kysely<TenantDatabase>, id: string, input: UpdateCustomerInput): Promise<Customer | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const CUSTOMER_REPOSITORY = Symbol('CUSTOMER_REPOSITORY');
