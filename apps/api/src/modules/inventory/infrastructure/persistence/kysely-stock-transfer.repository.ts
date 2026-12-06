import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  StockTransferLineRow,
  StockTransferListFilter,
  StockTransferListRow,
  StockTransferPageFilter,
  StockTransferRepository,
} from '../../application/ports/stock-transfer.repository';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type {
  DispatchedPiece,
  StockTransfer,
  StockTransferLine,
  StockTransferStatus,
  TransferLotRequest,
} from '../../domain/stock-transfer.entity';

// DATE read as 'YYYY-MM-DD' text so no time zone ever shifts the day.
const HEADER_COLUMNS = [
  'id',
  'transfer_number',
  'status',
  'from_warehouse_id',
  'from_location_id',
  'to_warehouse_id',
  'to_location_id',
  sql<string>`to_char(transfer_date, 'YYYY-MM-DD')`.as('transfer_date'),
  'notes',
  'created_by',
  'dispatched_by',
  'dispatched_at',
  'received_by',
  'received_at',
  'cancelled_by',
  'cancelled_at',
  'created_at',
  'updated_at',
] as const;

interface HeaderRow {
  id: string;
  transfer_number: string;
  status: string;
  from_warehouse_id: string;
  from_location_id: string;
  to_warehouse_id: string;
  to_location_id: string;
  transfer_date: string;
  notes: string | null;
  created_by: string | null;
  dispatched_by: string | null;
  dispatched_at: Date | null;
  received_by: string | null;
  received_at: Date | null;
  cancelled_by: string | null;
  cancelled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function headerToDomain(row: HeaderRow): StockTransfer {
  return {
    id: row.id,
    transferNumber: row.transfer_number,
    status: row.status as StockTransferStatus,
    fromWarehouseId: row.from_warehouse_id,
    fromLocationId: row.from_location_id,
    toWarehouseId: row.to_warehouse_id,
    toLocationId: row.to_location_id,
    transferDate: row.transfer_date,
    notes: row.notes,
    createdBy: row.created_by,
    dispatchedBy: row.dispatched_by,
    dispatchedAt: row.dispatched_at,
    receivedBy: row.received_by,
    receivedAt: row.received_at,
    cancelledBy: row.cancelled_by,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The transfers list in SQL (gap #59); `d` = stock_transfers. A transfer shows in both branches (the sending and the
 * receiving one), like BranchAccessInterceptor's rule for the plain list — so the branch limit is a condition here,
 * not `branchColumn`. The date is read as text (`transfer_day`) so no time zone shifts it.
 */
const TRANSFER_LIST: DocumentListSpec = {
  from: 'stock_transfers d JOIN warehouses fw ON fw.id = d.from_warehouse_id JOIN warehouses tw ON tw.id = d.to_warehouse_id',
  extraColumns: "to_char(d.transfer_date, 'YYYY-MM-DD') AS transfer_day, fw.name AS from_warehouse_name, tw.name AS to_warehouse_name",
  dateExpr: 'd.transfer_date',
  branchColumn: null,
  searchColumns: ['d.transfer_number', 'fw.name', 'tw.name', 'd.notes'],
};

function eitherBranch(branchIds: string[]) {
  return sql<boolean>`(fw.branch_id = ANY(${branchIds}::uuid[]) OR tw.branch_id = ANY(${branchIds}::uuid[]))`;
}

/** Still in transit `days` after it was dispatched (W7). */
function lateSince(days: number) {
  return sql<boolean>`d.dispatched_at < now() - make_interval(days => ${days}::int)`;
}

function jsonArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === 'string') {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }
  return [];
}

export class KyselyStockTransferRepository implements StockTransferRepository {
  async list(db: Kysely<TenantDatabase>, filter: StockTransferListFilter): Promise<StockTransfer[]> {
    let query = db.selectFrom('stock_transfers').select(HEADER_COLUMNS);
    if (filter.status) query = query.where('status', '=', filter.status);
    if (filter.warehouseId) {
      const warehouseId = filter.warehouseId;
      query = query.where((eb) =>
        eb.or([eb('from_warehouse_id', '=', warehouseId), eb('to_warehouse_id', '=', warehouseId)]),
      );
    }
    if (filter.toWarehouseId) query = query.where('to_warehouse_id', '=', filter.toWarehouseId);
    if (filter.toVansOnly) {
      query = query.where('to_warehouse_id', 'in', db.selectFrom('warehouses').select('id').where('kind', '=', 'van'));
    }
    const rows = await query.orderBy('created_at', 'desc').execute();
    return rows.map((row) => headerToDomain(row as HeaderRow));
  }

  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    filter: StockTransferPageFilter,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<StockTransferListRow>> {
    const narrow = [...(filters.narrow ?? [])];
    if (scope.branchIds) narrow.push(eitherBranch(scope.branchIds));
    if (filters.branchId) narrow.push(eitherBranch([filters.branchId]));
    if (filter.warehouseId) narrow.push(sql<boolean>`(d.from_warehouse_id = ${filter.warehouseId}::uuid OR d.to_warehouse_id = ${filter.warehouseId}::uuid)`);
    if (filter.fromWarehouseId) narrow.push(sql<boolean>`d.from_warehouse_id = ${filter.fromWarehouseId}::uuid`);
    if (filter.toWarehouseId) narrow.push(sql<boolean>`d.to_warehouse_id = ${filter.toWarehouseId}::uuid`);
    if (filter.toVansOnly) narrow.push(sql<boolean>`tw.kind = 'van'`);
    if (filter.lateAfterDays !== undefined) {
      narrow.push(sql<boolean>`(d.status = 'in_transit' AND ${lateSince(filter.lateAfterDays)})`);
    }
    const result = await pageDocuments<HeaderRow & { transfer_day: string; from_warehouse_name: string; to_warehouse_name: string }>(
      db,
      TRANSFER_LIST,
      { ...filters, branchId: undefined, narrow },
      scope,
      page,
    );
    return {
      ...result,
      rows: result.rows.map((row) => ({
        ...headerToDomain({ ...row, transfer_date: row.transfer_day }),
        fromWarehouseName: row.from_warehouse_name,
        toWarehouseName: row.to_warehouse_name,
      })),
    };
  }

  async awaitingReceipt(db: Kysely<TenantDatabase>, scope: ListScope, lateAfterDays: number): Promise<{ waiting: number; late: number }> {
    // A warehouse without a branch belongs to the main branch (migration 0130).
    const branchLimit = scope.branchIds
      ? sql<boolean>`COALESCE(tw.branch_id, ${scope.mainBranchId}::uuid) = ANY(${scope.branchIds}::uuid[])`
      : sql<boolean>`TRUE`;
    const result = await sql<{ waiting: string; late: string }>`
      SELECT count(*) AS waiting, count(*) FILTER (WHERE ${lateSince(lateAfterDays)}) AS late
      FROM stock_transfers d JOIN warehouses tw ON tw.id = d.to_warehouse_id
      WHERE d.status = 'in_transit' AND tw.kind <> 'van' AND ${branchLimit}
    `.execute(db);
    const row = result.rows[0];
    return { waiting: Number(row?.waiting ?? 0), late: Number(row?.late ?? 0) };
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<StockTransfer | null> {
    const row = await db.selectFrom('stock_transfers').select(HEADER_COLUMNS).where('id', '=', id).executeTakeFirst();
    return row ? headerToDomain(row as HeaderRow) : null;
  }

  async lockForUpdate(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    await db.selectFrom('stock_transfers').select('id').where('id', '=', id).forUpdate().execute();
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: Parameters<StockTransferRepository['create']>[1],
  ): Promise<StockTransfer> {
    const id = randomUUID();
    await db
      .insertInto('stock_transfers')
      .values({
        id,
        transfer_number: input.transferNumber,
        from_warehouse_id: input.fromWarehouseId,
        from_location_id: input.fromLocationId,
        to_warehouse_id: input.toWarehouseId,
        to_location_id: input.toLocationId,
        ...(input.transferDate ? { transfer_date: input.transferDate } : {}),
        notes: input.notes,
        created_by: input.createdBy,
      })
      .execute();
    return (await this.findById(db, id))!;
  }

  async updateHeader(
    db: Kysely<TenantDatabase>,
    id: string,
    input: Parameters<StockTransferRepository['updateHeader']>[2],
  ): Promise<StockTransfer | null> {
    await db
      .updateTable('stock_transfers')
      .set({
        ...(input.fromWarehouseId !== undefined ? { from_warehouse_id: input.fromWarehouseId } : {}),
        ...(input.fromLocationId !== undefined ? { from_location_id: input.fromLocationId } : {}),
        ...(input.toWarehouseId !== undefined ? { to_warehouse_id: input.toWarehouseId } : {}),
        ...(input.toLocationId !== undefined ? { to_location_id: input.toLocationId } : {}),
        ...(input.transferDate !== undefined ? { transfer_date: input.transferDate } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', id)
      .execute();
    return this.findById(db, id);
  }

  async setStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: StockTransferStatus,
    actor: { userId: string | null; step: 'dispatched' | 'received' | 'cancelled' },
  ): Promise<StockTransfer | null> {
    const stamp =
      actor.step === 'dispatched'
        ? { dispatched_by: actor.userId, dispatched_at: sql<Date>`now()` }
        : actor.step === 'received'
          ? { received_by: actor.userId, received_at: sql<Date>`now()` }
          : { cancelled_by: actor.userId, cancelled_at: sql<Date>`now()` };
    await db
      .updateTable('stock_transfers')
      .set({ status, ...stamp, updated_at: sql<Date>`now()` })
      .where('id', '=', id)
      .execute();
    return this.findById(db, id);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    await db.deleteFrom('stock_transfers').where('id', '=', id).execute();
  }

  async listLines(db: Kysely<TenantDatabase>, transferId: string): Promise<StockTransferLine[]> {
    const rows = await db
      .selectFrom('stock_transfer_lines')
      .selectAll()
      .where('stock_transfer_id', '=', transferId)
      .orderBy('line_number')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      stockTransferId: row.stock_transfer_id,
      lineNumber: row.line_number,
      productVariantId: row.product_variant_id,
      quantity: Number(row.quantity),
      unitOfMeasureId: row.unit_of_measure_id,
      unitFactor: Number(row.unit_factor),
      lots: jsonArray<TransferLotRequest>(row.lot_allocations),
      dispatched: jsonArray<DispatchedPiece>(row.dispatched),
      dispatchedValue:
        row.dispatched_value_amount !== null && row.dispatched_value_currency !== null
          ? Money.fromMinorUnits(BigInt(row.dispatched_value_amount), row.dispatched_value_currency)
          : null,
      receivedQuantity: row.received_quantity === null ? null : Number(row.received_quantity),
      notes: row.notes,
    }));
  }

  async replaceLines(db: Kysely<TenantDatabase>, transferId: string, lines: StockTransferLineRow[]): Promise<void> {
    await db.deleteFrom('stock_transfer_lines').where('stock_transfer_id', '=', transferId).execute();
    if (lines.length === 0) return;
    await db
      .insertInto('stock_transfer_lines')
      .values(
        lines.map((line, index) => ({
          id: randomUUID(),
          stock_transfer_id: transferId,
          line_number: index + 1,
          product_variant_id: line.productVariantId,
          quantity: String(line.quantity),
          unit_of_measure_id: line.unitOfMeasureId,
          unit_factor: String(line.unitFactor),
          lot_allocations: line.lots.length > 0 ? JSON.stringify(line.lots) : null,
          dispatched: null,
          notes: line.notes,
        })),
      )
      .execute();
  }

  async setDispatchedMany(
    db: Kysely<TenantDatabase>,
    updates: readonly {
      lineId: string;
      pieces: DispatchedPiece[];
      value: { amountMinorUnits: string; currency: string } | null;
    }[],
  ): Promise<void> {
    for (let start = 0; start < updates.length; start += 1000) {
      const values = sql.join(
        updates
          .slice(start, start + 1000)
          .map(
            (u) =>
              sql`(${u.lineId}::uuid, ${JSON.stringify(u.pieces)}::jsonb, ${u.value?.amountMinorUnits ?? null}::bigint, ${u.value?.currency ?? null}::text)`,
          ),
      );
      await sql`
        UPDATE stock_transfer_lines AS l
        SET dispatched = v.dispatched, dispatched_value_amount = v.amount, dispatched_value_currency = v.currency, updated_at = now()
        FROM (VALUES ${values}) AS v(id, dispatched, amount, currency)
        WHERE l.id = v.id`.execute(db);
    }
  }

  async setReceivedQuantities(db: Kysely<TenantDatabase>, updates: readonly { lineId: string; quantity: number }[]): Promise<void> {
    for (let start = 0; start < updates.length; start += 1000) {
      const values = sql.join(updates.slice(start, start + 1000).map((u) => sql`(${u.lineId}::uuid, ${String(u.quantity)}::numeric)`));
      await sql`
        UPDATE stock_transfer_lines AS l
        SET received_quantity = v.quantity, updated_at = now()
        FROM (VALUES ${values}) AS v(id, quantity)
        WHERE l.id = v.id`.execute(db);
    }
  }

  async inTransitValue(
    db: Kysely<TenantDatabase>,
  ): Promise<{ toWarehouseId: string; currency: string; valueMinorUnits: string; transfers: number }[]> {
    const rows = await db
      .selectFrom('stock_transfer_lines as l')
      .innerJoin('stock_transfers as t', 't.id', 'l.stock_transfer_id')
      .select([
        't.to_warehouse_id as to_warehouse_id',
        'l.dispatched_value_currency as currency',
        sql<string>`COALESCE(SUM(l.dispatched_value_amount), 0)::text`.as('value'),
        sql<string>`COUNT(DISTINCT t.id)::text`.as('transfers'),
      ])
      .where('t.status', '=', 'in_transit')
      .where('l.dispatched_value_currency', 'is not', null)
      .groupBy(['t.to_warehouse_id', 'l.dispatched_value_currency'])
      .execute();
    return rows.map((row) => ({
      toWarehouseId: row.to_warehouse_id,
      currency: row.currency!,
      valueMinorUnits: row.value,
      transfers: Number(row.transfers),
    }));
  }
}
