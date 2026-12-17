import { withTransaction } from '../../../../database/tenant/transaction.util';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { PriceListDto, PriceListKindDto, PriceListSummaryDto, SavePriceListDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import {
  BusinessRuleError,
  isPostgresForeignKeyViolation,
  isPostgresUniqueViolation,
} from '../../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../../shared/errors/entity-errors';
import { localIsoDate } from '../../../../shared/time/local-date';

/**
 * Price lists (wholesale, retail, distributors…) — plain CRUD (CLAUDE.md
 * §2.1): pricing only, no ledger effect. Saving sends the header and the
 * whole item set, which replaces the old items in one transaction. Which
 * price a document line gets is decided in one place on the client
 * (apps/web/src/components/product/sale-pricing.ts).
 *
 * Every method is scoped to one kind (migration 0115): 'sale' lists belong to customers and
 * sales documents, 'purchase' lists to suppliers and purchase documents. A list of the other
 * kind is "not found" here, so neither screen can read or change the other's lists.
 */
@Injectable()
export class PriceListsService {
  async list(db: Kysely<TenantDatabase>, kind: PriceListKindDto = 'sale'): Promise<PriceListSummaryDto[]> {
    const rows = await this.summaries(db)
      .where('pl.kind', '=', kind)
      .orderBy('pl.is_active', 'desc')
      .orderBy('pl.name')
      .execute();
    return rows.map(toSummary);
  }

  async getById(db: Kysely<TenantDatabase>, id: string, kind: PriceListKindDto = 'sale'): Promise<PriceListDto> {
    const row = await this.summaries(db).where('pl.id', '=', id).where('pl.kind', '=', kind).executeTakeFirst();
    if (!row) throw entityNotFound('PRICE_LIST', id);
    const items = await db
      .selectFrom('price_list_items')
      .select(['id', 'product_id', 'product_variant_id', 'unit_of_measure_id', 'valid_from', 'valid_to', 'min_quantity', 'price_amount'])
      .where('price_list_id', '=', id)
      .orderBy('product_id')
      .orderBy('product_variant_id')
      .orderBy('unit_of_measure_id')
      .orderBy('valid_from')
      .orderBy('min_quantity')
      .execute();
    const rules = await db
      .selectFrom('price_list_category_rules')
      .select(['category_id', 'adjust_percent'])
      .where('price_list_id', '=', id)
      .execute();
    return {
      ...toSummary(row),
      categoryRules: rules.map((rule) => ({ categoryId: rule.category_id, adjustPercent: trimDecimal(rule.adjust_percent) })),
      categoryAdjust: await this.expandCategoryRules(db, rules),
      items: items.map((item) => ({
        id: item.id,
        productId: item.product_id,
        productVariantId: item.product_variant_id,
        unitOfMeasureId: item.unit_of_measure_id,
        validFrom: dateText(item.valid_from),
        validTo: dateText(item.valid_to),
        minQuantity: trimDecimal(item.min_quantity),
        priceAmountMinorUnits: String(item.price_amount),
      })),
    };
  }

  async save(
    db: Kysely<TenantDatabase>,
    id: string | null,
    input: SavePriceListDto,
    kind: PriceListKindDto = 'sale',
  ): Promise<PriceListDto> {
    const items = input.items.map((item) => ({
      productId: item.productId,
      productVariantId: item.productVariantId ?? null,
      unitOfMeasureId: item.unitOfMeasureId ?? null,
      validFrom: item.validFrom ?? null,
      validTo: item.validTo ?? null,
      minQuantity: item.minQuantity ?? '0',
      price: item.priceAmountMinorUnits,
    }));
    assertDateRange(input.validFrom, input.validTo);
    for (const item of items) assertDateRange(item.validFrom, item.validTo);
    this.assertNoDuplicateItems(items);
    const rules = input.categoryRules ?? [];
    if (new Set(rules.map((r) => r.categoryId)).size !== rules.length) {
      throw new BusinessRuleError('The same category appears twice in the list.', { code: 'PRICE_LIST.DUPLICATE_CATEGORY' });
    }
    await this.assertVariantsBelongToProducts(db, items);
    await this.assertUnitsBelongToProducts(db, items);

    const listId = id ?? randomUUID();
    const header = {
      name: input.name,
      currency: input.currency,
      adjust_percent: input.adjustPercent ?? '0',
      is_active: input.isActive ?? true,
      valid_from: input.validFrom ?? null,
      valid_to: input.validTo ?? null,
      notes: input.notes ?? null,
    };
    try {
      await withTransaction(db, async (trx) => {
        if (id) {
          const updated = await trx
            .updateTable('price_lists')
            .set({ ...header, updated_at: new Date() })
            .where('id', '=', id)
            .where('kind', '=', kind)
            .executeTakeFirst();
          if (!updated.numUpdatedRows) throw entityNotFound('PRICE_LIST', id);
          await trx.deleteFrom('price_list_items').where('price_list_id', '=', id).execute();
          await trx.deleteFrom('price_list_category_rules').where('price_list_id', '=', id).execute();
        } else {
          await trx.insertInto('price_lists').values({ id: listId, kind, ...header }).execute();
        }
        if (rules.length) {
          await trx
            .insertInto('price_list_category_rules')
            .values(rules.map((r) => ({ id: randomUUID(), price_list_id: listId, category_id: r.categoryId, adjust_percent: r.adjustPercent })))
            .execute();
        }
        // Chunked: a big catalogue can have thousands of rows.
        for (let start = 0; start < items.length; start += 1000) {
          await trx
            .insertInto('price_list_items')
            .values(
              items.slice(start, start + 1000).map((item) => ({
                id: randomUUID(),
                price_list_id: listId,
                product_id: item.productId,
                product_variant_id: item.productVariantId,
                unit_of_measure_id: item.unitOfMeasureId,
                valid_from: item.validFrom,
                valid_to: item.validTo,
                min_quantity: item.minQuantity,
                price_amount: item.price,
              })),
            )
            .execute();
        }
      });
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('PRICE_LIST', 'name', input.name);
      throw err;
    }
    return this.getById(db, listId, kind);
  }

  /** A list still set on customers or suppliers can't go — deactivate it instead. */
  async delete(db: Kysely<TenantDatabase>, id: string, kind: PriceListKindDto = 'sale'): Promise<void> {
    try {
      const result = await db.deleteFrom('price_lists').where('id', '=', id).where('kind', '=', kind).executeTakeFirst();
      if (!result.numDeletedRows) throw entityNotFound('PRICE_LIST', id);
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new BusinessRuleError('This price list is still set on customers or suppliers; deactivate it instead.', {
          code: 'PRICE_LIST.IN_USE',
        });
      }
      throw err;
    }
  }

  /** Each category under a rule → the % of its nearest ruled ancestor (itself included). */
  private async expandCategoryRules(
    db: Kysely<TenantDatabase>,
    rules: { category_id: string; adjust_percent: string }[],
  ): Promise<Record<string, string>> {
    if (rules.length === 0) return {};
    const categories = await db.selectFrom('product_categories').select(['id', 'parent_id']).execute();
    const parent = new Map(categories.map((c) => [c.id, c.parent_id]));
    const own = new Map(rules.map((r) => [r.category_id, trimDecimal(r.adjust_percent)]));
    const out: Record<string, string> = {};
    for (const { id } of categories) {
      // Walk up (bounded, in case of a bad cycle) until a ruled category is found.
      let at: string | null | undefined = id;
      for (let depth = 0; at && depth < 50; depth += 1) {
        const hit = own.get(at);
        if (hit !== undefined) {
          out[id] = hit;
          break;
        }
        at = parent.get(at);
      }
    }
    return out;
  }

  /**
   * One price per (item, unit, quantity break) at any date: two rows of the same key may only differ by dates that
   * don't overlap (a regular price and a dated offer may sit together: the offer wins while in force).
   */
  private assertNoDuplicateItems(
    items: { productId: string; productVariantId: string | null; unitOfMeasureId: string | null; minQuantity: string; validFrom: string | null; validTo: string | null }[],
  ) {
    const byKey = new Map<string, { from: string; to: string; dated: boolean }[]>();
    for (const item of items) {
      const key = `${item.productId}|${item.productVariantId ?? ''}|${item.unitOfMeasureId ?? ''}|${Number(item.minQuantity)}`;
      const dated = Boolean(item.validFrom || item.validTo);
      const range = { from: item.validFrom ?? '0000-01-01', to: item.validTo ?? '9999-12-31', dated };
      const others = byKey.get(key) ?? [];
      // An undated row only clashes with another undated row; dated rows clash when their dates overlap.
      if (others.some((o) => o.dated === dated && (!dated || (o.from <= range.to && range.from <= o.to)))) {
        throw new BusinessRuleError('The same item, unit and minimum quantity appear twice in the list for the same dates.', {
          code: 'PRICE_LIST.DUPLICATE_ITEM',
        });
      }
      others.push(range);
      byKey.set(key, others);
    }
  }

  /** A unit price must be in one of the product's own trading units. */
  private async assertUnitsBelongToProducts(db: Kysely<TenantDatabase>, items: { productId: string; unitOfMeasureId: string | null }[]) {
    const wanted = items.filter((item) => item.unitOfMeasureId);
    if (wanted.length === 0) return;
    const rows = await db
      .selectFrom('product_units')
      .select(['product_id', 'unit_of_measure_id'])
      .where('product_id', 'in', [...new Set(wanted.map((item) => item.productId))])
      .execute();
    const known = new Set(rows.map((row) => `${row.product_id}|${row.unit_of_measure_id}`));
    for (const item of wanted) {
      if (!known.has(`${item.productId}|${item.unitOfMeasureId}`)) {
        throw new BusinessRuleError('This unit is not one of the product\'s units.', {
          code: 'PRICE_LIST.UNIT_NOT_OF_PRODUCT',
          params: { productId: item.productId },
        });
      }
    }
  }

  private async assertVariantsBelongToProducts(
    db: Kysely<TenantDatabase>,
    items: { productId: string; productVariantId: string | null }[],
  ) {
    const variantIds = [...new Set(items.flatMap((item) => (item.productVariantId ? [item.productVariantId] : [])))];
    if (variantIds.length === 0) return;
    const rows = await db.selectFrom('product_variants').select(['id', 'product_id']).where('id', 'in', variantIds).execute();
    const owner = new Map(rows.map((row) => [row.id, row.product_id]));
    for (const item of items) {
      if (item.productVariantId && owner.get(item.productVariantId) !== item.productId) {
        throw new BusinessRuleError('A price list item names a variant of another product.', {
          code: 'PRICE_LIST.VARIANT_MISMATCH',
        });
      }
    }
  }

  private summaries(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('price_lists as pl')
      .selectAll('pl')
      .select([
        sql<number>`(SELECT count(*)::int FROM price_list_items i WHERE i.price_list_id = pl.id)`.as('item_count'),
        sql<number>`(SELECT count(*)::int FROM customers c WHERE c.price_list_id = pl.id)`.as('customer_count'),
        sql<number>`(SELECT count(*)::int FROM suppliers s WHERE s.price_list_id = pl.id)`.as('supplier_count'),
      ]);
  }
}

function trimDecimal(value: string | number): string {
  const text = String(value);
  const trimmed = text.includes('.') ? text.replace(/\.?0+$/, '') : text;
  return trimmed === '-0' ? '0' : trimmed;
}

function toSummary(row: {
  id: string;
  kind: PriceListKindDto;
  name: string;
  currency: string;
  adjust_percent: string;
  is_active: boolean;
  valid_from: string | Date | null;
  valid_to: string | Date | null;
  notes: string | null;
  item_count: number;
  customer_count: number;
  supplier_count: number;
}): PriceListSummaryDto {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    currency: row.currency,
    adjustPercent: trimDecimal(row.adjust_percent),
    isActive: row.is_active,
    validFrom: dateText(row.valid_from),
    validTo: dateText(row.valid_to),
    notes: row.notes,
    itemCount: Number(row.item_count),
    customerCount: Number(row.customer_count),
    supplierCount: Number(row.supplier_count),
  };
}

/** A DATE column as YYYY-MM-DD (pg may hand it back as a local-midnight Date). */
function dateText(value: string | Date | null): string | null {
  if (value === null) return null;
  return typeof value === 'string' ? value.slice(0, 10) : localIsoDate(value);
}

function assertDateRange(from: string | null | undefined, to: string | null | undefined): void {
  if (from && to && to < from) {
    throw new BusinessRuleError('The end date is before the start date.', { code: 'PRICE_LIST.INVALID_DATES' });
  }
}
