import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { Product, CreateProductInput, UpdateProductInput } from '../../domain/product.entity';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

export interface ProductRepository {
  list(db: Kysely<TenantDatabase>): Promise<Product[]>;
  /** One page of the products (gap #59), filtered in SQL; `categoryId` includes its sub-categories. */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters & { categoryId?: string },
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Product>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<Product | null>;
  findByCode(db: Kysely<TenantDatabase>, code: string): Promise<Product | null>;
  /** The product of each of these variants, in one query (W3). Unknown variants are left out. */
  listByVariantIds(db: Kysely<TenantDatabase>, productVariantIds: readonly string[]): Promise<{ productVariantId: string; product: Product }[]>;
  /** The service resolves the code (typed or auto-generated) before calling this. */
  create(db: Kysely<TenantDatabase>, input: CreateProductInput & { code: string; unitOfMeasureId: string }): Promise<Product>;
  update(db: Kysely<TenantDatabase>, id: string, input: UpdateProductInput): Promise<Product | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean>;
  /** True once any of the product's variants has a stock movement — its unit/tracking then become immutable. */
  hasStockMovements(db: Kysely<TenantDatabase>, productId: string): Promise<boolean>;
}

export const PRODUCT_REPOSITORY = Symbol('PRODUCT_REPOSITORY');
