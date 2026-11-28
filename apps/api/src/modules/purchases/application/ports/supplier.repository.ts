import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type { Supplier, CreateSupplierInput, UpdateSupplierInput } from '../../domain/supplier.entity';

export interface SupplierRepository {
  list(db: Kysely<TenantDatabase>): Promise<Supplier[]>;
  /** One page of the list, filtered and scoped in SQL (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Supplier>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<Supplier | null>;
  create(db: Kysely<TenantDatabase>, input: CreateSupplierInput & { code: string }): Promise<Supplier>;
  update(db: Kysely<TenantDatabase>, id: string, input: UpdateSupplierInput): Promise<Supplier | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
}

export const SUPPLIER_REPOSITORY = Symbol('SUPPLIER_REPOSITORY');
