import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { PurchaseInvoicesTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  PurchaseInvoiceRepository,
  CreatePurchaseInvoiceRow,
  UpdatePurchaseInvoiceDraftRow,
} from '../../application/ports/purchase-invoice.repository';
import { PURCHASE_INVOICE_DRAFT_PREFIX, type PurchaseInvoice, type PurchaseInvoiceStatus } from '../../domain/purchase-invoice.entity';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';

import { toIsoDay } from '../../../../shared/time/document-date-guard';
import { discountFromRow, discountToRow } from '../../../../shared/pricing/document-discounts';
function toDomain(row: Selectable<PurchaseInvoicesTable>): PurchaseInvoice {
  return {
    id: row.id,
    branchId: row.branch_id,
    invoiceNumber: row.invoice_number,
    supplierInvoiceNumber: row.supplier_invoice_number,
    purchaseOrderId: row.purchase_order_id,
    status: row.status as PurchaseInvoiceStatus,
    invoiceDate: row.invoice_date,
    dueDate: row.due_date,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    pricesIncludeTax: row.prices_include_tax,
    voided: row.void_date
      ? { date: toIsoDay(row.void_date), reason: row.void_reason ?? '', at: row.voided_at ?? null, by: row.voided_by ?? null }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    currency: row.currency,
    ...discountFromRow(row, row.currency),
  };
}

export class KyselyPurchaseInvoiceRepository implements PurchaseInvoiceRepository {
  async list(db: Kysely<TenantDatabase>): Promise<PurchaseInvoice[]> {
    const rows = await db.selectFrom('purchase_invoices').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listByPurchaseOrderId(db: Kysely<TenantDatabase>, purchaseOrderId: string): Promise<PurchaseInvoice[]> {
    const rows = await db
      .selectFrom('purchase_invoices')
      .selectAll()
      .where('purchase_order_id', '=', purchaseOrderId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(toDomain);
  }

  async listPostedBySupplierId(db: Kysely<TenantDatabase>, supplierId: string): Promise<PurchaseInvoice[]> {
    const rows = await db
      .selectFrom('purchase_invoices')
      .innerJoin('purchase_orders', 'purchase_orders.id', 'purchase_invoices.purchase_order_id')
      .selectAll('purchase_invoices')
      .where('purchase_orders.supplier_id', '=', supplierId)
      .where('purchase_invoices.status', '=', 'posted')
      .orderBy('purchase_invoices.created_at')
      .execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseInvoice | null> {
    const row = await db.selectFrom('purchase_invoices').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreatePurchaseInvoiceRow): Promise<PurchaseInvoice> {
    const row = await db
      .insertInto('purchase_invoices')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, purchaseOrderId: input.purchaseOrderId }),
        id: randomUUID(),
        invoice_number: input.invoiceNumber,
        supplier_invoice_number: input.supplierInvoiceNumber,
        purchase_order_id: input.purchaseOrderId,
        status: 'draft',
        invoice_date: input.invoiceDate,
        due_date: input.dueDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        prices_include_tax: input.pricesIncludeTax ?? false,
        currency: input.currency,
        ...discountToRow(input),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: PurchaseInvoiceStatus,
    expectedStatus?: PurchaseInvoiceStatus | PurchaseInvoiceStatus[],
  ): Promise<PurchaseInvoice | null> {
    const row = await db
      .updateTable('purchase_invoices')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as PurchaseInvoiceStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('purchase_invoices').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  async nextDraftNumber(db: Kysely<TenantDatabase>): Promise<string> {
    const { rows } = await sql<{ n: string }>`SELECT nextval('purchase_invoice_draft_seq')::text AS n`.execute(db);
    return `${PURCHASE_INVOICE_DRAFT_PREFIX}${rows[0]!.n.padStart(6, '0')}`;
  }

  async updateDraft(db: Kysely<TenantDatabase>, id: string, input: UpdatePurchaseInvoiceDraftRow): Promise<PurchaseInvoice | null> {
    const row = await db
      .updateTable('purchase_invoices')
      .set({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, purchaseOrderId: input.purchaseOrderId }),
        supplier_invoice_number: input.supplierInvoiceNumber,
        invoice_date: input.invoiceDate,
        due_date: input.dueDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        prices_include_tax: input.pricesIncludeTax ?? false,
        currency: input.currency,
        ...discountToRow(input),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .where('status', '=', 'draft')
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async setInvoiceNumber(db: Kysely<TenantDatabase>, id: string, invoiceNumber: string): Promise<void> {
    await db.updateTable('purchase_invoices').set({ invoice_number: invoiceNumber }).where('id', '=', id).execute();
  }
}
