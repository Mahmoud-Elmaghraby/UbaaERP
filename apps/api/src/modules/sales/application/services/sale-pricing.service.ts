import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { PriceListDto } from '@erp-platform/contracts';
import { buildPricer, type Pricer, type PricingUnit, type PricingVariant } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { PriceListsService } from './price-lists.service';

/** One document context's prices: the pricer plus what it was built from. */
export interface SalePricingContext {
  currency: string;
  priceList: PriceListDto | null;
  pricer: Pricer;
}

/**
 * Server-side default sale prices — the same rules the web uses on every
 * sales document (@erp-platform/shared-kernel buildPricer), so a price the
 * ERP computes for the integration API (storefront price feed, storefront
 * orders) is the price a cashier would see for that customer. Read-only.
 */
@Injectable()
export class SalePricingService {
  constructor(private readonly priceLists: PriceListsService) {}

  /**
   * A sale price list (or none). The currency defaults to the list's own, else the tenant's; an inactive list, or one
   * in another currency than asked, prices as "no list" (shared rule).
   */
  async forPriceList(db: Kysely<TenantDatabase>, priceListId: string | null, currency?: string): Promise<SalePricingContext> {
    const priceList = priceListId ? await this.priceLists.getById(db, priceListId, 'sale') : null;
    const resolved = currency ?? priceList?.currency ?? (await tenantCurrency(db));
    return { currency: resolved, priceList, pricer: buildPricer(priceList, resolved, 'sale') };
  }

  /** The customer's own list, in the customer's default currency — what a direct sales document starts with. */
  async forCustomer(db: Kysely<TenantDatabase>, customerId: string): Promise<SalePricingContext> {
    const customer = await db
      .selectFrom('customers')
      .select(['price_list_id', 'default_currency'])
      .where('id', '=', customerId)
      .executeTakeFirst();
    if (!customer) throw entityNotFound('CUSTOMER', customerId);
    return this.forPriceList(db, customer.price_list_id, customer.default_currency);
  }

  /**
   * Variants in the pricer's shape, keyed by id: a variant's own price wins
   * over its product's (migration 0101), plus the product's trading units.
   * `variantIds` limits the load (an order's lines); omitted = every variant.
   */
  async loadVariants(db: Kysely<TenantDatabase>, variantIds?: readonly string[]): Promise<Map<string, PricingVariant>> {
    if (variantIds && variantIds.length === 0) return new Map();
    let query = db
      .selectFrom('product_variants')
      .innerJoin('products', 'products.id', 'product_variants.product_id')
      .select([
        'product_variants.id as id',
        'product_variants.product_id as product_id',
        'products.category_id as category_id',
        sql<string | null>`COALESCE(product_variants.sale_price_amount, products.sale_price_amount)`.as('sale_amount'),
        sql<string | null>`CASE WHEN product_variants.sale_price_amount IS NOT NULL THEN product_variants.sale_price_currency ELSE products.sale_price_currency END`.as('sale_currency'),
        sql<string | null>`COALESCE(product_variants.purchase_price_amount, products.purchase_price_amount)`.as('purchase_amount'),
        sql<string | null>`CASE WHEN product_variants.purchase_price_amount IS NOT NULL THEN product_variants.purchase_price_currency ELSE products.purchase_price_currency END`.as('purchase_currency'),
      ]);
    if (variantIds) query = query.where('product_variants.id', 'in', [...variantIds]);
    const rows = await query.execute();
    if (rows.length === 0) return new Map();

    let unitQuery = db
      .selectFrom('product_units')
      .select([
        'product_id',
        'unit_of_measure_id',
        'factor',
        'sale_price_amount',
        'sale_price_currency',
        'purchase_price_amount',
        'purchase_price_currency',
      ])
      .orderBy('factor');
    if (variantIds) unitQuery = unitQuery.where('product_id', 'in', [...new Set(rows.map((row) => row.product_id))]);
    const unitsByProduct = new Map<string, PricingUnit[]>();
    for (const unit of await unitQuery.execute()) {
      const units = unitsByProduct.get(unit.product_id) ?? [];
      units.push({
        unitOfMeasureId: unit.unit_of_measure_id,
        // The web prices with Number(factor) (lookup DTO); the same number here keeps both sides identical.
        factor: Number(unit.factor),
        salePrice: money(unit.sale_price_amount, unit.sale_price_currency),
        purchasePrice: money(unit.purchase_price_amount, unit.purchase_price_currency),
      });
      unitsByProduct.set(unit.product_id, units);
    }

    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          productId: row.product_id,
          categoryId: row.category_id,
          salePrice: money(row.sale_amount, row.sale_currency),
          purchasePrice: money(row.purchase_amount, row.purchase_currency),
          units: unitsByProduct.get(row.product_id) ?? [],
        },
      ]),
    );
  }
}

async function tenantCurrency(db: Kysely<TenantDatabase>): Promise<string> {
  const row = await db.selectFrom('tenant_settings').select('currency_code').limit(1).executeTakeFirst();
  return row?.currency_code ?? 'EGP';
}

function money(amount: string | null, currency: string | null) {
  return amount !== null && currency !== null ? { amountMinorUnits: amount, currency } : null;
}
