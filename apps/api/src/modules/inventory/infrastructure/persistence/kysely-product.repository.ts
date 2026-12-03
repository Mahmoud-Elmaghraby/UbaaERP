import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { ProductsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type { ProductRepository } from '../../application/ports/product.repository';
import type {
  Product,
  ProductTrackingType,
  ProductItemType,
  ProductMasterDataInput,
  CreateProductInput,
  UpdateProductInput,
} from '../../domain/product.entity';

/**
 * Products as a server-paged list (gap #59): by name, active / inactive tabs, search by code, name, a variant's SKU
 * or barcode, or an extra (pack) barcode. Items are shared master data — no branch.
 */
const LIST: DocumentListSpec = {
  from: 'products d',
  dateExpr: 'd.created_at::date',
  branchColumn: null,
  searchColumns: [
    'd.code',
    'd.name',
    `(SELECT string_agg(v.sku || ' ' || COALESCE(v.barcode, ''), ' ') FROM product_variants v WHERE v.product_id = d.id)`,
    `(SELECT string_agg(b.barcode, ' ') FROM product_barcodes b JOIN product_variants v ON v.id = b.product_variant_id WHERE v.product_id = d.id)`,
  ],
  statusExpr: "CASE WHEN d.is_active THEN 'active' ELSE 'inactive' END",
  orderBy: 'd.name, d.id',
};

function toDomain(row: Selectable<ProductsTable>): Product {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    unitOfMeasureId: row.unit_of_measure_id,
    trackVariants: row.track_variants,
    trackingType: row.tracking_type as ProductTrackingType,
    attributes: (row.attributes ?? []) as string[],
    isActive: row.is_active,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    itemType: row.item_type as ProductItemType,
    categoryId: row.category_id,
    brandId: row.brand_id,
    salePrice: toMoney(row.sale_price_amount, row.sale_price_currency),
    minSalePrice: toMoney(row.min_sale_price_amount, row.min_sale_price_currency),
    purchasePrice: toMoney(row.purchase_price_amount, row.purchase_price_currency),
    taxRuleId: row.tax_rule_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMoney(amount: string | null, currency: string | null): Money | null {
  return amount !== null && currency !== null ? Money.fromMinorUnits(BigInt(amount), currency) : null;
}

/** Only the master-data columns the caller actually sent (undefined = leave unchanged). */
function masterDataColumns(input: ProductMasterDataInput) {
  return {
    ...(input.itemType !== undefined ? { item_type: input.itemType } : {}),
    ...(input.categoryId !== undefined ? { category_id: input.categoryId } : {}),
    ...(input.brandId !== undefined ? { brand_id: input.brandId } : {}),
    ...(input.taxRuleId !== undefined ? { tax_rule_id: input.taxRuleId } : {}),
    ...(input.salePrice !== undefined
      ? {
          sale_price_amount: input.salePrice ? input.salePrice.toMinorUnits().toString() : null,
          sale_price_currency: input.salePrice ? input.salePrice.currency : null,
        }
      : {}),
    ...(input.minSalePrice !== undefined
      ? {
          min_sale_price_amount: input.minSalePrice ? input.minSalePrice.toMinorUnits().toString() : null,
          min_sale_price_currency: input.minSalePrice ? input.minSalePrice.currency : null,
        }
      : {}),
    ...(input.purchasePrice !== undefined
      ? {
          purchase_price_amount: input.purchasePrice ? input.purchasePrice.toMinorUnits().toString() : null,
          purchase_price_currency: input.purchasePrice ? input.purchasePrice.currency : null,
        }
      : {}),
  };
}

export class KyselyProductRepository implements ProductRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters & { categoryId?: string },
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Product>> {
    const narrow = filters.categoryId
      ? [
          sql<boolean>`d.category_id IN (
            WITH RECURSIVE tree AS (
              SELECT id FROM product_categories WHERE id = ${filters.categoryId}::uuid
              UNION ALL
              SELECT c.id FROM product_categories c JOIN tree ON c.parent_id = tree.id
            ) SELECT id FROM tree)`,
        ]
      : [];
    const result = await pageDocuments<Selectable<ProductsTable>>(db, LIST, { ...filters, narrow }, scope, page);
    return { ...result, rows: result.rows.map(toDomain) };
  }

  async list(db: Kysely<TenantDatabase>): Promise<Product[]> {
    const rows = await db.selectFrom('products').selectAll().orderBy('name').execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<Product | null> {
    const row = await db.selectFrom('products').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async listByVariantIds(
    db: Kysely<TenantDatabase>,
    productVariantIds: readonly string[],
  ): Promise<{ productVariantId: string; product: Product }[]> {
    if (productVariantIds.length === 0) return [];
    const rows = await db
      .selectFrom('product_variants as v')
      .innerJoin('products', 'products.id', 'v.product_id')
      .selectAll('products')
      .select('v.id as variant_id')
      .where('v.id', 'in', [...new Set(productVariantIds)])
      .execute();
    return rows.map(({ variant_id, ...product }) => ({ productVariantId: variant_id, product: toDomain(product) }));
  }

  async findByCode(db: Kysely<TenantDatabase>, code: string): Promise<Product | null> {
    const row = await db.selectFrom('products').selectAll().where('code', '=', code).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateProductInput & { code: string; unitOfMeasureId: string }): Promise<Product> {
    const row = await db
      .insertInto('products')
      .values({
        ...masterDataColumns(input),
        id: randomUUID(),
        code: input.code,
        name: input.name,
        description: input.description ?? null,
        unit_of_measure_id: input.unitOfMeasureId,
        track_variants: input.trackVariants ?? false,
        tracking_type: input.trackingType ?? 'none',
        attributes: JSON.stringify(input.attributes ?? []),
        is_active: input.isActive ?? true,
        custom_fields: JSON.stringify(input.customFields ?? {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateProductInput): Promise<Product | null> {
    const row = await db
      .updateTable('products')
      .set({
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.unitOfMeasureId !== undefined ? { unit_of_measure_id: input.unitOfMeasureId } : {}),
        ...(input.trackVariants !== undefined ? { track_variants: input.trackVariants } : {}),
        ...(input.trackingType !== undefined ? { tracking_type: input.trackingType } : {}),
        ...(input.attributes !== undefined ? { attributes: JSON.stringify(input.attributes) } : {}),
        ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
        ...(input.customFields !== undefined ? { custom_fields: JSON.stringify(input.customFields) } : {}),
        ...masterDataColumns(input),
        updated_at: sql`now()`,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('products').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  async hasStockMovements(db: Kysely<TenantDatabase>, productId: string): Promise<boolean> {
    const row = await db
      .selectFrom('stock_movements')
      .innerJoin('product_variants', 'product_variants.id', 'stock_movements.product_variant_id')
      .select('stock_movements.id')
      .where('product_variants.product_id', '=', productId)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }
}
