import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { StockMovementsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  StockMovementListFilter,
  CreateStockMovementRow,
  StockMovementListRow,
  StockMovementPageFilter,
  StockMovementRepository,
} from '../../application/ports/stock-movement.repository';
import type { StockMovement, StockMovementType } from '../../domain/stock-movement.entity';
import { localIsoDate } from '../../../../shared/time/local-date';
import {
  pageDocuments,
  type DocumentListSpec,
  type DocumentPage,
  type DocumentPageFilters,
} from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

/**
 * The movements ledger as a paged list (gap #59): the branch is the warehouse's; the tabs count per movement type;
 * the search looks in the item's name / code / SKU / barcode, the movement's notes and the source document's number
 * (delivery, return, receipt, transfer, adjustment, count, van settlement). Newest business date first, ties in the
 * order they were recorded (the movement_date, created_at index).
 *
 * The source documents are LEFT JOINed on their primary key (one per reference type, the same documents
 * resolveDocumentReferences reads): unused without a search, so Postgres drops them and the first page stays an index
 * scan; with a search they are hash joins.
 */
const REFERENCE_JOINS = [
  ['delivery', 'deliveries', 'delivery_number'],
  ['sales_return', 'sales_returns', 'return_number'],
  ['goods_receipt', 'goods_receipts', 'receipt_number'],
  ['purchase_return', 'purchase_returns', 'return_number'],
  ['stock_transfer', 'stock_transfers', 'transfer_number'],
  ['stock_adjustment', 'stock_adjustments', 'adjustment_number'],
  ['stock_count', 'stock_counts', 'count_number'],
  ['opening_balance', 'stock_counts', 'count_number'],
  ['van_settlement', 'van_settlements', 'number'],
] as const;
const MOVEMENT_LIST: DocumentListSpec = {
  from:
    'stock_movements d JOIN warehouses w ON w.id = d.warehouse_id ' +
    'JOIN product_variants pv ON pv.id = d.product_variant_id JOIN products p ON p.id = pv.product_id ' +
    REFERENCE_JOINS.map(
      ([type, table], i) => `LEFT JOIN ${table} ref${i} ON d.reference_type = '${type}' AND ref${i}.id = d.reference_id`,
    ).join(' '),
  extraColumns: 'p.name AS product_name, pv.sku AS variant_sku',
  dateExpr: 'd.movement_date',
  branchColumn: 'w.branch_id',
  statusExpr: 'd.movement_type',
  searchColumns: [
    'p.name',
    'p.code',
    'pv.sku',
    'pv.barcode',
    'd.notes',
    `COALESCE(${REFERENCE_JOINS.map(([, , column], i) => `ref${i}.${column}`).join(', ')})`,
  ],
  orderBy: 'd.movement_date DESC, d.created_at DESC, d.id DESC',
};

function toRow(input: CreateStockMovementRow) {
  return {
    id: randomUUID(),
    product_variant_id: input.productVariantId,
    location_id: input.locationId,
    warehouse_id: input.warehouseId,
    movement_type: input.movementType,
    quantity: input.quantity.toString(),
    unit_cost_amount: input.unitCost ? input.unitCost.toMinorUnits().toString() : null,
    unit_cost_currency: input.unitCost ? input.unitCost.currency : null,
    resulting_average_cost_amount: input.resultingAverageCost.toMinorUnits().toString(),
    resulting_average_cost_currency: input.resultingAverageCost.currency,
    total_cost_amount: input.totalCost ? input.totalCost.toMinorUnits().toString() : null,
    reference_type: input.referenceType ?? null,
    reference_id: input.referenceId ?? null,
    related_movement_id: input.relatedMovementId ?? null,
    stock_lot_id: input.stockLotId ?? null,
    notes: input.notes ?? null,
    created_by: input.createdBy ?? null,
    movement_date: input.movementDate ?? localIsoDate(),
  };
}

function toDomain(row: Selectable<StockMovementsTable>): StockMovement {
  return {
    id: row.id,
    productVariantId: row.product_variant_id,
    locationId: row.location_id,
    warehouseId: row.warehouse_id,
    movementType: row.movement_type as StockMovementType,
    quantity: Number(row.quantity),
    unitCost:
      row.unit_cost_amount === null || row.unit_cost_currency === null
        ? null
        : Money.fromMinorUnits(BigInt(row.unit_cost_amount), row.unit_cost_currency),
    resultingAverageCost: Money.fromMinorUnits(
      BigInt(row.resulting_average_cost_amount),
      row.resulting_average_cost_currency,
    ),
    totalCost:
      row.total_cost_amount === null
        ? null
        : Money.fromMinorUnits(
            BigInt(row.total_cost_amount),
            row.unit_cost_currency ?? row.resulting_average_cost_currency,
          ),
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    relatedMovementId: row.related_movement_id,
    stockLotId: row.stock_lot_id,
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: row.created_at,
    movementDate: String(row.movement_date),
  };
}

export class KyselyStockMovementRepository implements StockMovementRepository {
  async list(
    db: Kysely<TenantDatabase>,
    filter?: StockMovementListFilter,
  ): Promise<StockMovement[]> {
    let query = db
      .selectFrom('stock_movements')
      .selectAll()
      .orderBy('movement_date', 'desc')
      .orderBy('created_at', 'desc');
    if (filter?.productVariantId) query = query.where('product_variant_id', '=', filter.productVariantId);
    if (filter?.warehouseId) query = query.where('warehouse_id', '=', filter.warehouseId);
    if (filter?.locationId) query = query.where('location_id', '=', filter.locationId);
    if (filter?.movementTypes?.length) query = query.where('movement_type', 'in', filter.movementTypes);
    if (filter?.fromDate) query = query.where('movement_date', '>=', filter.fromDate);
    if (filter?.toDate) query = query.where('movement_date', '<=', filter.toDate);
    const rows = await query.execute();
    return rows.map(toDomain);
  }

  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    filter: StockMovementPageFilter,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<StockMovementListRow>> {
    const narrow = [...(filters.narrow ?? [])];
    if (filter.productVariantId) narrow.push(sql<boolean>`d.product_variant_id = ${filter.productVariantId}::uuid`);
    if (filter.warehouseId) narrow.push(sql<boolean>`d.warehouse_id = ${filter.warehouseId}::uuid`);
    if (filter.locationId) narrow.push(sql<boolean>`d.location_id = ${filter.locationId}::uuid`);
    if (filter.movementTypes?.length) narrow.push(sql<boolean>`d.movement_type = ANY(${filter.movementTypes}::text[])`);
    const result = await pageDocuments<Selectable<StockMovementsTable> & { product_name: string; variant_sku: string }>(
      db,
      MOVEMENT_LIST,
      { ...filters, narrow },
      scope,
      page,
    );
    return {
      ...result,
      rows: result.rows.map((row) => ({ ...toDomain(row), productName: row.product_name, sku: row.variant_sku })),
    };
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<StockMovement | null> {
    const row = await db.selectFrom('stock_movements').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateStockMovementRow): Promise<StockMovement> {
    const row = await db.insertInto('stock_movements').values(toRow(input)).returningAll().executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async createMany(db: Kysely<TenantDatabase>, inputs: readonly CreateStockMovementRow[]): Promise<StockMovement[]> {
    const values = inputs.map(toRow);
    const byId = new Map<string, StockMovement>();
    // 18 parameters a row: 1,000 rows a statement stays far under Postgres' 65,535.
    for (let start = 0; start < values.length; start += 1000) {
      const rows = await db.insertInto('stock_movements').values(values.slice(start, start + 1000)).returningAll().execute();
      for (const row of rows) byId.set(row.id, toDomain(row));
    }
    return values.map((value) => byId.get(value.id)!);
  }

  async quantityByLocationForReferences(
    db: Kysely<TenantDatabase>,
    referenceType: string,
    referenceIds: readonly string[],
    productVariantId: string,
  ): Promise<{ locationId: string; warehouseId: string; quantity: number }[]> {
    if (referenceIds.length === 0) return [];
    const rows = await db
      .selectFrom('stock_movements')
      .select(['location_id', 'warehouse_id', sql<string>`SUM(quantity)`.as('quantity')])
      .where('reference_type', '=', referenceType)
      .where('reference_id', 'in', referenceIds)
      .where('product_variant_id', '=', productVariantId)
      .groupBy(['location_id', 'warehouse_id'])
      .orderBy('location_id')
      .execute();
    return rows
      .map((row) => ({ locationId: row.location_id, warehouseId: row.warehouse_id, quantity: Number(row.quantity) }))
      .filter((row) => row.quantity > 0);
  }

  async sumForReference(
    db: Kysely<TenantDatabase>,
    referenceType: string,
    referenceId: string,
    productVariantId: string,
  ): Promise<{ quantity: number; totalCostMinorUnits: bigint; currency: string } | null> {
    const row = await db
      .selectFrom('stock_movements')
      .select([
        sql<string>`SUM(quantity)`.as('quantity'),
        sql<string>`SUM(COALESCE(total_cost_amount, ROUND(quantity * COALESCE(unit_cost_amount, resulting_average_cost_amount))))`.as(
          'total',
        ),
        sql<string>`MIN(resulting_average_cost_currency)`.as('currency'),
      ])
      .where('reference_type', '=', referenceType)
      .where('reference_id', '=', referenceId)
      .where('product_variant_id', '=', productVariantId)
      .executeTakeFirst();
    if (!row || row.quantity === null || Number(row.quantity) <= 0) return null;
    return {
      quantity: Number(row.quantity),
      totalCostMinorUnits: BigInt(String(row.total).split('.')[0]!),
      currency: row.currency,
    };
  }

  async existsForReference(db: Kysely<TenantDatabase>, referenceType: string, referenceId: string): Promise<boolean> {
    const row = await db
      .selectFrom('stock_movements')
      .select('id')
      .where('reference_type', '=', referenceType)
      .where('reference_id', '=', referenceId)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  async linkRelatedMovement(db: Kysely<TenantDatabase>, id: string, relatedMovementId: string): Promise<void> {
    await db
      .updateTable('stock_movements')
      .set({ related_movement_id: relatedMovementId })
      .where('id', '=', id)
      .execute();
  }
}
