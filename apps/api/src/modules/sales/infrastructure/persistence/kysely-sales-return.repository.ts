import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { SalesReturnsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  SalesReturnRepository,
  CreateSalesReturnRow,
} from '../../application/ports/sales-return.repository';
import type { SalesReturn, SalesReturnStatus } from '../../domain/sales-return.entity';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

/** A return with its delivery, customer and the value of its credit note (stored totals, migration 0148). */
const LIST: DocumentListSpec = {
  from: `sales_returns d JOIN deliveries dl ON dl.id = d.delivery_id JOIN sales_orders o ON o.id = dl.sales_order_id
    JOIN customers c ON c.id = o.customer_id LEFT JOIN sales_credit_notes cn ON cn.sales_return_id = d.id`,
  extraColumns: 'dl.delivery_number AS delivery_number, c.name AS party_name, cn.total_currency AS note_currency, cn.grand_total::text AS note_total',
  dateExpr: 'COALESCE(d.return_date, d.created_at::date)',
  branchColumn: 'd.branch_id',
  docRepColumn: 'o.sales_rep_id',
  customerRepColumn: 'c.sales_rep_id',
  partyColumn: 'o.customer_id',
  searchColumns: ['d.return_number', 'dl.delivery_number', 'c.name'],
  money: { amount: 'cn.grand_total', currency: 'cn.total_currency' },
};

function toDomain(row: Selectable<SalesReturnsTable>): SalesReturn {
  return {
    id: row.id,
    branchId: row.branch_id,
    returnNumber: row.return_number,
    deliveryId: row.delivery_id,
    status: row.status as SalesReturnStatus,
    returnDate: row.return_date,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselySalesReturnRepository implements SalesReturnRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<SalesReturn & { deliveryNumber: string; customerName: string; currency: string | null; totalMinorUnits: string | null }>> {
    const result = await pageDocuments<
      Selectable<SalesReturnsTable> & { delivery_number: string; party_name: string; note_currency: string | null; note_total: string | null }
    >(db, LIST, filters, scope, page);
    return {
      ...result,
      rows: result.rows.map((row) => ({
        ...toDomain(row),
        deliveryNumber: row.delivery_number,
        customerName: row.party_name,
        currency: row.note_currency,
        totalMinorUnits: row.note_total,
      })),
    };
  }

  async list(db: Kysely<TenantDatabase>): Promise<SalesReturn[]> {
    const rows = await db.selectFrom('sales_returns').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listByDeliveryId(db: Kysely<TenantDatabase>, deliveryId: string): Promise<SalesReturn[]> {
    const rows = await db
      .selectFrom('sales_returns')
      .selectAll()
      .where('delivery_id', '=', deliveryId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<SalesReturn | null> {
    const row = await db.selectFrom('sales_returns').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateSalesReturnRow): Promise<SalesReturn> {
    const row = await db
      .insertInto('sales_returns')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, deliveryId: input.deliveryId }),
        id: randomUUID(),
        return_number: input.returnNumber,
        delivery_id: input.deliveryId,
        status: 'draft',
        return_date: input.returnDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: SalesReturnStatus,
    expectedStatus?: SalesReturnStatus | SalesReturnStatus[],
  ): Promise<SalesReturn | null> {
    const row = await db
      .updateTable('sales_returns')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as SalesReturnStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('sales_returns').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
