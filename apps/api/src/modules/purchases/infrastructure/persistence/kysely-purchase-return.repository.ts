import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { PurchaseReturnsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type {
  PurchaseReturnRepository,
  CreatePurchaseReturnRow,
} from '../../application/ports/purchase-return.repository';
import type { PurchaseReturn, PurchaseReturnStatus } from '../../domain/purchase-return.entity';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';

/** The server-paged list (gap #59). */
const LIST: DocumentListSpec = {
  from: `purchase_returns d JOIN goods_receipts g ON g.id = d.goods_receipt_id JOIN purchase_orders o ON o.id = g.purchase_order_id
    JOIN suppliers s ON s.id = o.supplier_id LEFT JOIN purchase_debit_notes dn ON dn.purchase_return_id = d.id`,
  extraColumns: 'g.receipt_number AS receipt_number, s.name AS party_name, dn.total_currency AS note_currency, dn.grand_total::text AS note_total',
  dateExpr: 'COALESCE(d.return_date, d.created_at::date)',
  branchColumn: 'd.branch_id',
  partyColumn: 'o.supplier_id',
  searchColumns: ['d.return_number', 'g.receipt_number', 's.name'],
  money: { amount: 'dn.grand_total', currency: 'dn.total_currency' },
};

function toDomain(row: Selectable<PurchaseReturnsTable>): PurchaseReturn {
  return {
    id: row.id,
    branchId: row.branch_id,
    returnNumber: row.return_number,
    goodsReceiptId: row.goods_receipt_id,
    status: row.status as PurchaseReturnStatus,
    returnDate: row.return_date,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyPurchaseReturnRepository implements PurchaseReturnRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<PurchaseReturn & { receiptNumber: string; supplierName: string; currency: string | null; totalMinorUnits: string | null }>> {
    const result = await pageDocuments<Selectable<PurchaseReturnsTable> & { receipt_number: string; party_name: string; note_currency: string | null; note_total: string | null }>(db, LIST, filters, scope, page);
    return { ...result, rows: result.rows.map((row) => ({ ...toDomain(row), receiptNumber: row.receipt_number, supplierName: row.party_name, currency: row.note_currency, totalMinorUnits: row.note_total })) };
  }

  async list(db: Kysely<TenantDatabase>): Promise<PurchaseReturn[]> {
    const rows = await db.selectFrom('purchase_returns').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listByGoodsReceiptId(db: Kysely<TenantDatabase>, goodsReceiptId: string): Promise<PurchaseReturn[]> {
    const rows = await db
      .selectFrom('purchase_returns')
      .selectAll()
      .where('goods_receipt_id', '=', goodsReceiptId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseReturn | null> {
    const row = await db.selectFrom('purchase_returns').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreatePurchaseReturnRow): Promise<PurchaseReturn> {
    const row = await db
      .insertInto('purchase_returns')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, goodsReceiptId: input.goodsReceiptId }),
        id: randomUUID(),
        return_number: input.returnNumber,
        goods_receipt_id: input.goodsReceiptId,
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
    status: PurchaseReturnStatus,
    expectedStatus?: PurchaseReturnStatus | PurchaseReturnStatus[],
  ): Promise<PurchaseReturn | null> {
    const row = await db
      .updateTable('purchase_returns')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as PurchaseReturnStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('purchase_returns').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
