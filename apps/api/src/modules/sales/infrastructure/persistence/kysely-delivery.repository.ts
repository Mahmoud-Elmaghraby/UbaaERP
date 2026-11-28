import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { DeliveriesTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  DeliveryRepository,
  CreateDeliveryRow,
} from '../../application/ports/delivery.repository';
import type { Delivery, DeliveryStatus } from '../../domain/delivery.entity';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

/** A delivery belongs to its warehouse's branch; it is a rep's when its order or the order's customer is theirs. */
const LIST: DocumentListSpec = {
  from: 'deliveries d JOIN sales_orders o ON o.id = d.sales_order_id JOIN customers c ON c.id = o.customer_id JOIN warehouses w ON w.id = d.warehouse_id',
  extraColumns: 'o.so_number AS so_number, c.name AS party_name, w.name AS warehouse_name',
  dateExpr: 'COALESCE(d.delivery_date, d.created_at::date)',
  branchColumn: 'w.branch_id',
  docRepColumn: 'o.sales_rep_id',
  customerRepColumn: 'c.sales_rep_id',
  partyColumn: 'o.customer_id',
  searchColumns: ['d.delivery_number', 'o.so_number', 'c.name'],
};

function toDomain(row: Selectable<DeliveriesTable>): Delivery {
  return {
    id: row.id,
    deliveryNumber: row.delivery_number,
    salesOrderId: row.sales_order_id,
    warehouseId: row.warehouse_id,
    status: row.status as DeliveryStatus,
    deliveryDate: row.delivery_date,
    sourceSalesInvoiceId: row.source_sales_invoice_id ?? null,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyDeliveryRepository implements DeliveryRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Delivery & { salesOrderNumber: string; customerName: string; warehouseName: string }>> {
    const result = await pageDocuments<Selectable<DeliveriesTable> & { so_number: string; party_name: string; warehouse_name: string }>(db, LIST, filters, scope, page);
    return {
      ...result,
      rows: result.rows.map((row) => ({ ...toDomain(row), salesOrderNumber: row.so_number, customerName: row.party_name, warehouseName: row.warehouse_name })),
    };
  }

  async list(db: Kysely<TenantDatabase>): Promise<Delivery[]> {
    const rows = await db.selectFrom('deliveries').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listBySalesOrderId(db: Kysely<TenantDatabase>, salesOrderId: string): Promise<Delivery[]> {
    const rows = await db
      .selectFrom('deliveries')
      .selectAll()
      .where('sales_order_id', '=', salesOrderId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<Delivery | null> {
    const row = await db.selectFrom('deliveries').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateDeliveryRow): Promise<Delivery> {
    const row = await db
      .insertInto('deliveries')
      .values({
        id: randomUUID(),
        delivery_number: input.deliveryNumber,
        sales_order_id: input.salesOrderId,
        warehouse_id: input.warehouseId,
        status: 'draft',
        delivery_date: input.deliveryDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        source_sales_invoice_id: input.sourceSalesInvoiceId ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async listBySourceSalesInvoiceId(db: Kysely<TenantDatabase>, salesInvoiceId: string): Promise<Delivery[]> {
    const rows = await db
      .selectFrom('deliveries')
      .selectAll()
      .where('source_sales_invoice_id', '=', salesInvoiceId)
      .orderBy('created_at')
      .execute();
    return rows.map(toDomain);
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: DeliveryStatus,
    expectedStatus?: DeliveryStatus | DeliveryStatus[],
  ): Promise<Delivery | null> {
    const row = await db
      .updateTable('deliveries')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as DeliveryStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('deliveries').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
