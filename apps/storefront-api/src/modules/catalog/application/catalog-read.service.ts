import { Injectable } from '@nestjs/common';
import type { MoneyDto, SfCatalogDto, SfItemDto, SfQuoteDto, SfQuoteRequest } from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import type { Kysely } from 'kysely';
import { DEFAULT_PRICE_LIST_REF, type StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import type { AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { CheckoutRulesService } from './checkout-rules.service';
import { candidateKey, priceCart, type CartPricing, type PricedUnitCandidate } from '../domain/cart-pricing';

type Db = Kysely<StorefrontTenantDatabase>;

export const toMoneyDto = (m: Money): MoneyDto => ({ amountMinorUnits: m.toMinorUnits().toString(), currency: m.currency });

/**
 * The customer's view of the cached catalogue, with their own prices (plan §5). Hidden items, items the source
 * switched off and units nobody may buy at a price are left out. Nothing here reads another customer's data: the
 * only customer input is the token's own price list.
 */
@Injectable()
export class CatalogReadService {
  constructor(
    private readonly connections: StorefrontConnectionManager,
    private readonly checkout: CheckoutRulesService,
  ) {}

  async catalog(tenant: ResolvedTenant, customer: AuthenticatedCustomer): Promise<SfCatalogDto> {
    const db = this.connections.getClient(tenant.schemaName);
    const categories = await db.selectFrom('catalog_categories').selectAll().where('active', '=', true).orderBy('sort').orderBy('name').execute();
    const categoryIds = new Map(categories.map((c) => [c.source_id, c.id]));
    const candidates = await this.candidates(db, customer);

    const rows = await db
      .selectFrom('catalog_items as i')
      .innerJoin('catalog_variants as v', 'v.item_id', 'i.id')
      .leftJoin('item_overrides as o', 'o.item_id', 'i.id')
      .select([
        'i.id as item_id',
        'i.name as item_name',
        'i.category_source_id',
        'i.description',
        'i.image_url',
        'v.id as variant_id',
        'v.name as variant_name',
        'o.featured',
        'o.sort',
        'o.description as o_description',
        'o.image_url as o_image_url',
      ])
      .where('i.active', '=', true)
      .where('v.active', '=', true)
      .where((eb) => eb.or([eb('o.hidden', 'is', null), eb('o.hidden', '=', false)]))
      .execute();
    const variantsPerItem = new Map<string, number>();
    for (const r of rows) variantsPerItem.set(r.item_id, (variantsPerItem.get(r.item_id) ?? 0) + 1);

    const units = await db.selectFrom('catalog_units').select(['id', 'item_id', 'name', 'factor', 'is_default']).where('active', '=', true).orderBy('factor').execute();
    const unitsByItem = new Map<string, typeof units>();
    for (const u of units) unitsByItem.set(u.item_id, [...(unitsByItem.get(u.item_id) ?? []), u]);

    const items: (SfItemDto & { sort: number | null })[] = [];
    for (const r of rows) {
      const itemUnits = (unitsByItem.get(r.item_id) ?? []).map((u) => {
        const c = candidates.get(candidateKey(r.variant_id, u.id));
        const price = c?.listPrice ?? c?.defaultPrice ?? null;
        return { id: u.id, name: u.name, factor: Number(u.factor), isDefault: u.is_default, price: price ? toMoneyDto(price) : null };
      });
      if (!itemUnits.some((u) => u.price)) continue; // nothing this customer can buy
      items.push({
        id: r.item_id,
        variantId: r.variant_id,
        categoryId: r.category_source_id ? (categoryIds.get(r.category_source_id) ?? null) : null,
        name: (variantsPerItem.get(r.item_id) ?? 0) > 1 ? `${r.item_name} - ${r.variant_name}` : r.item_name,
        description: r.o_description ?? r.description,
        imageUrl: r.o_image_url ?? r.image_url,
        featured: r.featured ?? false,
        units: itemUnits,
        sort: r.sort ?? null,
      });
    }
    items.sort((a, b) => Number(b.featured) - Number(a.featured) || (a.sort ?? 1e9) - (b.sort ?? 1e9) || a.name.localeCompare(b.name, 'ar'));

    const lastSync = await db.selectFrom('sync_runs').select('finished_at').where('kind', '=', 'catalog').where('error', 'is', null).orderBy('started_at', 'desc').executeTakeFirst();
    return {
      categories: categories.map((c) => ({
        id: c.id,
        parentId: c.parent_source_id ? (categoryIds.get(c.parent_source_id) ?? null) : null,
        name: c.name,
        sort: c.sort,
      })),
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      items: items.map(({ sort, ...item }) => item),
      syncedAt: lastSync?.finished_at ?? null,
    };
  }

  async quote(tenant: ResolvedTenant, customer: AuthenticatedCustomer, request: SfQuoteRequest): Promise<SfQuoteDto> {
    const pricing = await this.priceCart(tenant, customer, request.lines);
    const rules = await this.checkout.forQuote(tenant, customer, pricing.total);
    return {
      lines: pricing.lines.map((l) => ({
        itemId: l.itemId,
        variantId: l.variantId,
        unitId: l.unitId,
        name: l.itemName,
        unitName: l.unitName,
        quantity: l.quantity,
        unitPrice: toMoneyDto(l.unitPrice),
        lineTotal: toMoneyDto(l.lineTotal),
        note: l.note,
      })),
      unavailable: pricing.unavailable,
      total: pricing.total ? toMoneyDto(pricing.total) : null,
      minimumOrder: rules?.minimumOrder ? toMoneyDto(rules.minimumOrder) : null,
      checks: rules?.checks ?? null,
    };
  }

  /** Re-prices a cart from the cache: used by quote and again at checkout, so the app never sets a price. */
  async priceCart(tenant: ResolvedTenant, customer: AuthenticatedCustomer, lines: SfQuoteRequest['lines']): Promise<CartPricing> {
    const db = this.connections.getClient(tenant.schemaName);
    const candidates = await this.candidates(db, customer, [...new Set(lines.map((l) => l.variantId))]);
    return priceCart(lines, candidates);
  }

  /** Every buyable (variant, unit) with its list and default price; optionally only for some variants. */
  private async candidates(db: Db, customer: AuthenticatedCustomer, variantIds?: string[]): Promise<Map<string, PricedUnitCandidate>> {
    if (variantIds && variantIds.length === 0) return new Map();
    let q = db
      .selectFrom('catalog_variants as v')
      .innerJoin('catalog_items as i', 'i.id', 'v.item_id')
      .innerJoin('catalog_units as u', 'u.item_id', 'i.id')
      .leftJoin('item_overrides as o', 'o.item_id', 'i.id')
      .select(['i.id as item_id', 'i.name as item_name', 'v.id as variant_id', 'v.name as variant_name', 'u.id as unit_id', 'u.name as unit_name', 'u.source_unit_id'])
      .where('i.active', '=', true)
      .where('v.active', '=', true)
      .where('u.active', '=', true)
      .where((eb) => eb.or([eb('o.hidden', 'is', null), eb('o.hidden', '=', false)]));
    if (variantIds) q = q.where('v.id', 'in', variantIds);
    const rows = await q.execute();
    if (rows.length === 0) return new Map();

    const lists = [...new Set([customer.priceListRef, DEFAULT_PRICE_LIST_REF].filter((r): r is string => r !== null))];
    let pq = db.selectFrom('price_cache').select(['price_list_ref', 'variant_id', 'source_unit_id', 'amount_minor', 'currency']).where('price_list_ref', 'in', lists);
    if (variantIds) pq = pq.where('variant_id', 'in', variantIds);
    const prices = new Map<string, Money>();
    for (const p of await pq.execute()) {
      prices.set(`${p.price_list_ref}|${p.variant_id}|${p.source_unit_id ?? ''}`, Money.fromMinorUnits(BigInt(p.amount_minor), p.currency.trim()));
    }

    const result = new Map<string, PricedUnitCandidate>();
    for (const r of rows) {
      const suffix = `${r.variant_id}|${r.source_unit_id ?? ''}`;
      result.set(candidateKey(r.variant_id, r.unit_id), {
        itemId: r.item_id,
        variantId: r.variant_id,
        unitId: r.unit_id,
        itemName: r.item_name,
        unitName: r.unit_name,
        listPrice: customer.priceListRef ? (prices.get(`${customer.priceListRef}|${suffix}`) ?? null) : null,
        defaultPrice: prices.get(`${DEFAULT_PRICE_LIST_REF}|${suffix}`) ?? null,
      });
    }
    return result;
  }
}
