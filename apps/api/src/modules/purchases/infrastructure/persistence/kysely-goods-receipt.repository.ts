import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { GoodsReceiptsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type {
  GoodsReceiptRepository,
  CreateGoodsReceiptRow,
} from '../../application/ports/goods-receipt.repository';
import type { GoodsReceipt, GoodsReceiptStatus } from '../../domain/goods-receipt.entity';
import { normalizeRate } from '../../../../shared/catalog/currency-rate-reader';

/** The server-paged list (gap #59). */
const LIST: DocumentListSpec = {
  from: 'goods_receipts d JOIN purchase_orders o ON o.id = d.purchase_order_id JOIN suppliers s ON s.id = o.supplier_id JOIN warehouses w ON w.id = d.warehouse_id',
  extraColumns: 'o.po_number AS po_number, s.name AS party_name, w.name AS warehouse_name',
  dateExpr: 'COALESCE(d.received_date, d.created_at::date)',
  // A receipt belongs to its warehouse's branch.
  branchColumn: 'w.branch_id',
  partyColumn: 'o.supplier_id',
  searchColumns: ['d.receipt_number', 'o.po_number', 's.name'],
};

function toDomain(row: Selectable<GoodsReceiptsTable>): GoodsReceipt {
  return {
    id: row.id,
    receiptNumber: row.receipt_number,
    purchaseOrderId: row.purchase_order_id,
    warehouseId: row.warehouse_id,
    status: row.status as GoodsReceiptStatus,
    receivedDate: row.received_date,
    exchangeRate: row.exchange_rate === null ? null : normalizeRate(String(row.exchange_rate)),
    sourcePurchaseInvoiceId: row.source_purchase_invoice_id ?? null,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyGoodsReceiptRepository implements GoodsReceiptRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<GoodsReceipt & { purchaseOrderNumber: string; supplierName: string; warehouseName: string }>> {
    const result = await pageDocuments<Selectable<GoodsReceiptsTable> & { po_number: string; party_name: string; warehouse_name: string }>(db, LIST, filters, scope, page);
    return { ...result, rows: result.rows.map((row) => ({ ...toDomain(row), purchaseOrderNumber: row.po_number, supplierName: row.party_name, warehouseName: row.warehouse_name })) };
  }

  async list(db: Kysely<TenantDatabase>): Promise<GoodsReceipt[]> {
    const rows = await db.selectFrom('goods_receipts').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listByPurchaseOrderId(db: Kysely<TenantDatabase>, purchaseOrderId: string): Promise<GoodsReceipt[]> {
    const rows = await db
      .selectFrom('goods_receipts')
      .selectAll()
      .where('purchase_order_id', '=', purchaseOrderId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<GoodsReceipt | null> {
    const row = await db.selectFrom('goods_receipts').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateGoodsReceiptRow): Promise<GoodsReceipt> {
    const row = await db
      .insertInto('goods_receipts')
      .values({
        id: randomUUID(),
        receipt_number: input.receiptNumber,
        purchase_order_id: input.purchaseOrderId,
        warehouse_id: input.warehouseId,
        status: 'draft',
        received_date: input.receivedDate,
        exchange_rate: input.exchangeRate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        source_purchase_invoice_id: input.sourcePurchaseInvoiceId ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async listBySourcePurchaseInvoiceId(db: Kysely<TenantDatabase>, purchaseInvoiceId: string): Promise<GoodsReceipt[]> {
    const rows = await db
      .selectFrom('goods_receipts')
      .selectAll()
      .where('source_purchase_invoice_id', '=', purchaseInvoiceId)
      .orderBy('created_at')
      .execute();
    return rows.map(toDomain);
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: GoodsReceiptStatus,
    expectedStatus?: GoodsReceiptStatus | GoodsReceiptStatus[],
  ): Promise<GoodsReceipt | null> {
    const row = await db
      .updateTable('goods_receipts')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as GoodsReceiptStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async setExchangeRate(db: Kysely<TenantDatabase>, id: string, rate: string): Promise<void> {
    await db.updateTable('goods_receipts').set({ exchange_rate: rate }).where('id', '=', id).execute();
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('goods_receipts').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
