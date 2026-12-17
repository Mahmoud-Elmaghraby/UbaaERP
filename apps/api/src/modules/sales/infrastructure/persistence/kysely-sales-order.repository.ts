import { randomUUID } from 'node:crypto';
import { Money } from '@erp-platform/shared-kernel';
import type { Kysely, Selectable } from 'kysely';
import type { SalesOrdersTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  SalesOrderRepository,
  CreateSalesOrderRow,
  UpdateSalesOrderRow,
} from '../../application/ports/sales-order.repository';
import type { DiscountType, SalesOrder, SalesOrderStatus } from '../../domain/sales-order.entity';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

const LIST: DocumentListSpec = {
  from: 'sales_orders d JOIN customers c ON c.id = d.customer_id',
  extraColumns: `c.name AS party_name,
    (SELECT COALESCE(SUM(si.grand_total), 0) FROM sales_invoices si WHERE si.sales_order_id = d.id AND si.status <> 'cancelled')::text AS invoiced_total`,
  dateExpr: 'd.created_at::date',
  branchColumn: 'd.branch_id',
  docRepColumn: 'd.sales_rep_id',
  customerRepColumn: 'c.sales_rep_id',
  partyColumn: 'd.customer_id',
  searchColumns: ['d.so_number', 'c.name'],
};

function toDomain(row: Selectable<SalesOrdersTable>): SalesOrder {
  return {
    id: row.id,
    branchId: row.branch_id,
    soNumber: row.so_number,
    customerId: row.customer_id,
    sourceQuotationId: row.source_quotation_id,
    status: row.status as SalesOrderStatus,
    currency: row.currency,
    salesRepId: row.sales_rep_id,
    warehouseId: row.warehouse_id,
    closedAt: row.closed_at,
    closeReason: row.close_reason,
    discountType: row.discount_type as DiscountType | null,
    discountPercentage: row.discount_percentage === null ? null : Number(row.discount_percentage),
    // row.currency is guaranteed non-null whenever discount_fixed_amount is
    // (migration 0062's sales_orders_discount_fixed_requires_currency CHECK).
    discountFixedAmount:
      row.discount_fixed_amount === null ? null : Money.fromMinorUnits(BigInt(row.discount_fixed_amount), row.currency!),
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselySalesOrderRepository implements SalesOrderRepository {
  async list(db: Kysely<TenantDatabase>): Promise<SalesOrder[]> {
    const rows = await db.selectFrom('sales_orders').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<SalesOrder & { customerName: string; invoicedMinorUnits: string }>> {
    const result = await pageDocuments<Selectable<SalesOrdersTable> & { party_name: string; invoiced_total: string }>(db, LIST, filters, scope, page);
    return {
      ...result,
      rows: result.rows.map((row) => ({ ...toDomain(row), customerName: row.party_name, invoicedMinorUnits: row.invoiced_total })),
    };
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<SalesOrder | null> {
    const row = await db.selectFrom('sales_orders').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateSalesOrderRow): Promise<SalesOrder> {
    const row = await db
      .insertInto('sales_orders')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, warehouseId: input.warehouseId }),
        warehouse_id: input.warehouseId,
        id: randomUUID(),
        so_number: input.soNumber,
        customer_id: input.customerId,
        source_quotation_id: input.sourceQuotationId,
        status: 'draft',
        currency: input.currency,
        discount_type: input.discountType,
        discount_percentage: input.discountPercentage === null ? null : String(input.discountPercentage),
        discount_fixed_amount: input.discountFixedAmount ? input.discountFixedAmount.toMinorUnits().toString() : null,
        sales_rep_id: input.salesRepId,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        ...(input.origin ? { source: input.origin.source, external_ref: input.origin.externalRef, external_key: input.origin.externalKey } : {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async markClosed(db: Kysely<TenantDatabase>, id: string, input: { userId: string | null; reason: string }): Promise<SalesOrder | null> {
    const row = await db
      .updateTable('sales_orders')
      .set({ closed_at: new Date(), closed_by_user_id: input.userId, close_reason: input.reason, updated_at: new Date() })
      .where('id', '=', id)
      .where('closed_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateSalesOrderRow): Promise<SalesOrder | null> {
    const row = await db
      .updateTable('sales_orders')
      .set({
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.salesRepId !== undefined ? { sales_rep_id: input.salesRepId } : {}),
        ...(input.warehouseId !== undefined ? { warehouse_id: input.warehouseId } : {}),
        ...(input.customFields !== undefined ? { custom_fields: JSON.stringify(input.customFields) } : {}),
        ...(input.discountType !== undefined ? { discount_type: input.discountType } : {}),
        ...(input.discountPercentage !== undefined
          ? { discount_percentage: input.discountPercentage === null ? null : String(input.discountPercentage) }
          : {}),
        ...(input.discountFixedAmount !== undefined
          ? { discount_fixed_amount: input.discountFixedAmount ? input.discountFixedAmount.toMinorUnits().toString() : null }
          : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: SalesOrderStatus,
    expectedStatus?: SalesOrderStatus | SalesOrderStatus[],
  ): Promise<SalesOrder | null> {
    const row = await db
      .updateTable('sales_orders')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as SalesOrderStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('sales_orders').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
