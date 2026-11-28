import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { PurchaseOrdersTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import { discountFromRow, discountToRow } from '../../../../shared/pricing/document-discounts';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type {
  PurchaseOrderRepository,
  CreatePurchaseOrderRow,
  UpdatePurchaseOrderRow,
} from '../../application/ports/purchase-order.repository';
import type { PurchaseOrder, PurchaseOrderStatus } from '../../domain/purchase-order.entity';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';

/** The server-paged list (gap #59). */
const LIST: DocumentListSpec = {
  from: 'purchase_orders d JOIN suppliers s ON s.id = d.supplier_id',
  extraColumns: 's.name AS party_name',
  dateExpr: 'd.created_at::date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.po_number', 's.name'],
};

function toDomain(row: Selectable<PurchaseOrdersTable>): PurchaseOrder {
  return {
    id: row.id,
    branchId: row.branch_id,
    poNumber: row.po_number,
    supplierId: row.supplier_id,
    sourceQuotationId: row.source_quotation_id,
    status: row.status as PurchaseOrderStatus,
    expectedDeliveryDate: row.expected_delivery_date,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    currency: row.currency,
    ...discountFromRow(row, row.currency),
  };
}

export class KyselyPurchaseOrderRepository implements PurchaseOrderRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<PurchaseOrder & { supplierName: string }>> {
    const result = await pageDocuments<Selectable<PurchaseOrdersTable> & { party_name: string }>(db, LIST, filters, scope, page);
    return { ...result, rows: result.rows.map((row) => ({ ...toDomain(row), supplierName: row.party_name })) };
  }

  async list(db: Kysely<TenantDatabase>): Promise<PurchaseOrder[]> {
    const rows = await db.selectFrom('purchase_orders').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseOrder | null> {
    const row = await db.selectFrom('purchase_orders').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreatePurchaseOrderRow): Promise<PurchaseOrder> {
    const row = await db
      .insertInto('purchase_orders')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId }),
        id: randomUUID(),
        po_number: input.poNumber,
        supplier_id: input.supplierId,
        source_quotation_id: input.sourceQuotationId,
        status: 'draft',
        expected_delivery_date: input.expectedDeliveryDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        currency: input.currency,
        ...discountToRow(input),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async update(
    db: Kysely<TenantDatabase>,
    id: string,
    input: UpdatePurchaseOrderRow,
  ): Promise<PurchaseOrder | null> {
    const row = await db
      .updateTable('purchase_orders')
      .set({
        ...(input.supplierId !== undefined ? { supplier_id: input.supplierId } : {}),
        ...(input.branchId !== undefined ? { branch_id: input.branchId } : {}),
        ...(input.expectedDeliveryDate !== undefined ? { expected_delivery_date: input.expectedDeliveryDate } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.customFields !== undefined ? { custom_fields: JSON.stringify(input.customFields) } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.discount !== undefined ? discountToRow(input.discount) : {}),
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
    status: PurchaseOrderStatus,
    expectedStatus?: PurchaseOrderStatus | PurchaseOrderStatus[],
  ): Promise<PurchaseOrder | null> {
    const row = await db
      .updateTable('purchase_orders')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as PurchaseOrderStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async setSourcePurchaseInvoiceId(db: Kysely<TenantDatabase>, id: string, purchaseInvoiceId: string): Promise<void> {
    await db
      .updateTable('purchase_orders')
      .set({ source_purchase_invoice_id: purchaseInvoiceId })
      .where('id', '=', id)
      .execute();
  }

  async findBySourcePurchaseInvoiceId(
    db: Kysely<TenantDatabase>,
    purchaseInvoiceId: string,
  ): Promise<PurchaseOrder | null> {
    const row = await db
      .selectFrom('purchase_orders')
      .selectAll()
      .where('source_purchase_invoice_id', '=', purchaseInvoiceId)
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('purchase_orders').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
