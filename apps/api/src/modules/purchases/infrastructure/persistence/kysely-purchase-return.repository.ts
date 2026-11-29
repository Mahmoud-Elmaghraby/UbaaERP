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
import { nextDraftReference } from '../../../../shared/numbering/draft-reference';

/** The server-paged list (gap #59). */
const LIST: DocumentListSpec = {
  // A return may span several receipts (gap #72, 0153): the receipt column shows the one receipt, when there is one.
  from: `purchase_returns d LEFT JOIN goods_receipts g ON g.id = d.goods_receipt_id
    JOIN suppliers s ON s.id = d.supplier_id LEFT JOIN purchase_debit_notes dn ON dn.purchase_return_id = d.id`,
  extraColumns: "COALESCE(g.receipt_number, '') AS receipt_number, s.name AS party_name, dn.total_currency AS note_currency, dn.grand_total::text AS note_total",
  dateExpr: 'COALESCE(d.return_date, d.created_at::date)',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.return_number', 'g.receipt_number', 's.name'],
  money: { amount: 'dn.grand_total', currency: 'dn.total_currency' },
};

function toDomain(row: Selectable<PurchaseReturnsTable>): PurchaseReturn {
  return {
    id: row.id,
    branchId: row.branch_id,
    returnNumber: row.return_number,
    goodsReceiptId: row.goods_receipt_id,
    supplierId: row.supplier_id,
    warehouseId: row.warehouse_id,
    sourcePurchaseInvoiceId: row.source_purchase_invoice_id,
    sourceLocation: row.source_location === 'damaged' ? 'damaged' : 'stock',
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
      .where((eb) =>
        eb.or([
          eb('goods_receipt_id', '=', goodsReceiptId),
          eb(
            'id',
            'in',
            eb
              .selectFrom('purchase_return_lines as l')
              .innerJoin('goods_receipt_lines as g', 'g.id', 'l.goods_receipt_line_id')
              .select('l.purchase_return_id')
              .where('g.goods_receipt_id', '=', goodsReceiptId),
          ),
        ]),
      )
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
        branch_id: await resolveBranchId(db, { branchId: input.branchId, warehouseId: input.warehouseId }),
        id: randomUUID(),
        return_number: input.returnNumber,
        goods_receipt_id: input.goodsReceiptId,
        supplier_id: input.supplierId,
        warehouse_id: input.warehouseId,
        source_purchase_invoice_id: input.sourcePurchaseInvoiceId,
        source_location: input.sourceLocation ?? 'stock',
        status: 'draft',
        return_date: input.returnDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async updateDraft(db: Kysely<TenantDatabase>, id: string, input: Omit<CreatePurchaseReturnRow, 'returnNumber'>): Promise<PurchaseReturn | null> {
    const row = await db
      .updateTable('purchase_returns')
      .set({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, warehouseId: input.warehouseId }),
        goods_receipt_id: input.goodsReceiptId,
        supplier_id: input.supplierId,
        warehouse_id: input.warehouseId,
        source_purchase_invoice_id: input.sourcePurchaseInvoiceId,
        source_location: input.sourceLocation ?? 'stock',
        return_date: input.returnDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .where('status', '=', 'draft')
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  nextDraftNumber(db: Kysely<TenantDatabase>): Promise<string> {
    return nextDraftReference(db, 'purchase_return_draft_seq');
  }

  async setReturnNumber(db: Kysely<TenantDatabase>, id: string, returnNumber: string): Promise<void> {
    await db.updateTable('purchase_returns').set({ return_number: returnNumber }).where('id', '=', id).execute();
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
