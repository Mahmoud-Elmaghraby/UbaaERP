import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type {
  LandedCostsTable,
  LandedCostAllocationsTable,
  TenantDatabase,
} from '../../../../database/tenant/kysely-client';
import type {
  LandedCostRepository,
  CreateLandedCostHeaderInput,
  CreateLandedCostAllocationInput,
} from '../../application/ports/landed-cost.repository';
import type { LandedCost, LandedCostAllocation, LandedCostAllocationMethod } from '../../domain/landed-cost.entity';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

/**
 * The landed costs list as a paged list (gap #59). A landed cost has no status or branch: the tabs count per
 * allocation method; search by notes or reference; totals of the cost per currency.
 */
const LANDED_COST_LIST: DocumentListSpec = {
  from: 'landed_costs d',
  dateExpr: 'd.created_at::date',
  branchColumn: null,
  statusExpr: 'd.allocation_method',
  searchColumns: ['d.notes', 'd.reference_type', 'd.reference_id'],
  money: { amount: 'd.total_cost_amount', currency: 'd.total_cost_currency' },
};

type SourceInvoices = ReadonlyMap<string, { id: string; invoiceNumber: string }>;

function headerToDomain(
  row: Selectable<LandedCostsTable>,
  allocations: LandedCostAllocation[],
  sources: SourceInvoices = new Map(),
): LandedCost {
  return {
    id: row.id,
    totalCost: Money.fromMinorUnits(BigInt(row.total_cost_amount), row.total_cost_currency),
    allocationMethod: row.allocation_method as LandedCostAllocationMethod,
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: row.created_at,
    allocations,
    sourcePurchaseInvoiceLineId: row.source_purchase_invoice_line_id ?? null,
    sourceInvoice: row.source_purchase_invoice_line_id ? (sources.get(row.source_purchase_invoice_line_id) ?? null) : null,
    voided:
      row.voided_at && row.void_date
        ? { date: String(row.void_date).slice(0, 10), reason: row.void_reason ?? '', at: row.voided_at, by: row.voided_by ?? null }
        : null,
  };
}

function allocationToDomain(row: Selectable<LandedCostAllocationsTable>): LandedCostAllocation {
  return {
    id: row.id,
    landedCostId: row.landed_cost_id,
    stockMovementId: row.stock_movement_id,
    productVariantId: row.product_variant_id,
    locationId: row.location_id,
    warehouseId: row.warehouse_id,
    allocatedAmount: Money.fromMinorUnits(BigInt(row.allocated_amount_amount), row.allocated_amount_currency),
    expensedAmount: Money.fromMinorUnits(BigInt(row.expensed_amount), row.allocated_amount_currency),
    resultingAverageCost: Money.fromMinorUnits(
      BigInt(row.resulting_average_cost_amount),
      row.resulting_average_cost_currency,
    ),
    onHandAtApply: row.on_hand_at_apply === null || row.on_hand_at_apply === undefined ? null : Number(row.on_hand_at_apply),
    createdAt: row.created_at,
  };
}

export class KyselyLandedCostRepository implements LandedCostRepository {
  async list(db: Kysely<TenantDatabase>): Promise<LandedCost[]> {
    const headers = await db.selectFrom('landed_costs').selectAll().orderBy('created_at', 'desc').execute();
    return this.withAllocations(db, headers);
  }

  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<LandedCost>> {
    const result = await pageDocuments<Selectable<LandedCostsTable>>(db, LANDED_COST_LIST, filters, scope, page);
    return { ...result, rows: await this.withAllocations(db, result.rows) };
  }

  private async withAllocations(db: Kysely<TenantDatabase>, headers: Selectable<LandedCostsTable>[]): Promise<LandedCost[]> {
    if (headers.length === 0) return [];

    const allocationRows = await db
      .selectFrom('landed_cost_allocations')
      .selectAll()
      .where(
        'landed_cost_id',
        'in',
        headers.map((h) => h.id),
      )
      .execute();
    const allocationsByHeaderId = new Map<string, LandedCostAllocation[]>();
    for (const row of allocationRows) {
      const allocation = allocationToDomain(row);
      const list = allocationsByHeaderId.get(allocation.landedCostId) ?? [];
      list.push(allocation);
      allocationsByHeaderId.set(allocation.landedCostId, list);
    }

    const sources = await sourceInvoicesOf(db, headers);
    return headers.map((row) => headerToDomain(row, allocationsByHeaderId.get(row.id) ?? [], sources));
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<LandedCost | null> {
    const row = await db.selectFrom('landed_costs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) return null;

    const allocationRows = await db
      .selectFrom('landed_cost_allocations')
      .selectAll()
      .where('landed_cost_id', '=', id)
      .execute();

    return headerToDomain(row, allocationRows.map(allocationToDomain), await sourceInvoicesOf(db, [row]));
  }

  async createHeader(db: Kysely<TenantDatabase>, input: CreateLandedCostHeaderInput): Promise<LandedCost> {
    const row = await db
      .insertInto('landed_costs')
      .values({
        id: randomUUID(),
        total_cost_amount: input.totalCost.toMinorUnits().toString(),
        total_cost_currency: input.totalCost.currency,
        allocation_method: input.allocationMethod,
        reference_type: input.referenceType ?? null,
        reference_id: input.referenceId ?? null,
        notes: input.notes ?? null,
        created_by: input.createdBy ?? null,
        source_purchase_invoice_line_id: input.sourcePurchaseInvoiceLineId ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return headerToDomain(row, []);
  }

  async createAllocation(
    db: Kysely<TenantDatabase>,
    input: CreateLandedCostAllocationInput,
  ): Promise<LandedCostAllocation> {
    const row = await db
      .insertInto('landed_cost_allocations')
      .values({
        id: randomUUID(),
        landed_cost_id: input.landedCostId,
        stock_movement_id: input.stockMovementId,
        product_variant_id: input.productVariantId,
        location_id: input.locationId,
        warehouse_id: input.warehouseId,
        allocated_amount_amount: input.allocatedAmount.toMinorUnits().toString(),
        allocated_amount_currency: input.allocatedAmount.currency,
        expensed_amount: input.expensedAmount.toMinorUnits().toString(),
        resulting_average_cost_amount: input.resultingAverageCost.toMinorUnits().toString(),
        resulting_average_cost_currency: input.resultingAverageCost.currency,
        on_hand_at_apply: String(input.onHandAtApply),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return allocationToDomain(row);
  }

  async markVoided(
    db: Kysely<TenantDatabase>,
    id: string,
    input: { date: string; reason: string; by: string | null },
  ): Promise<boolean> {
    const result = await db
      .updateTable('landed_costs')
      .set({ voided_at: sql`now()`, voided_by: input.by, void_date: input.date, void_reason: input.reason })
      .where('id', '=', id)
      .where('voided_at', 'is', null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) === 1;
  }
}

/** The bill (id, number) of each linked cost's source line — read-only display data from Purchases. */
async function sourceInvoicesOf(db: Kysely<TenantDatabase>, headers: Selectable<LandedCostsTable>[]): Promise<SourceInvoices> {
  const lineIds = [...new Set(headers.map((h) => h.source_purchase_invoice_line_id).filter((id): id is string => !!id))];
  if (lineIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('purchase_invoice_lines as l')
    .innerJoin('purchase_invoices as i', 'i.id', 'l.purchase_invoice_id')
    .select(['l.id as lineId', 'i.id as invoiceId', 'i.invoice_number'])
    .where('l.id', 'in', lineIds)
    .execute();
  return new Map(rows.map((r) => [r.lineId, { id: r.invoiceId, invoiceNumber: r.invoice_number }]));
}
