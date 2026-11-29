import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { SupplierPaymentsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type {
  SupplierPaymentRepository,
  CreateSupplierPaymentRow,
} from '../../application/ports/supplier-payment.repository';
import type {
  SupplierPayment,
  SupplierPaymentStatus,
  SupplierPaymentMethod,
} from '../../domain/supplier-payment.entity';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';

import { toIsoDay } from '../../../../shared/time/document-date-guard';
/** The server-paged list (gap #59). */
const LIST: DocumentListSpec = {
  from: 'supplier_payments d JOIN suppliers s ON s.id = d.supplier_id',
  extraColumns: 's.name AS party_name',
  dateExpr: 'COALESCE(d.payment_date, d.created_at::date)',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.payment_number', 'd.reference_number', 'd.cheque_number', 's.name'],
  money: { amount: 'd.amount_amount', currency: 'd.amount_currency' },
};

function toDomain(row: Selectable<SupplierPaymentsTable>): SupplierPayment {
  return {
    id: row.id,
    branchId: row.branch_id,
    paymentNumber: row.payment_number,
    supplierId: row.supplier_id,
    status: row.status as SupplierPaymentStatus,
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method as SupplierPaymentMethod,
    referenceNumber: row.reference_number,
    amount: Money.fromMinorUnits(BigInt(row.amount_amount), row.amount_currency),
    settlementDiscount: Money.fromMinorUnits(BigInt(row.settlement_discount_amount ?? '0'), row.amount_currency),
    treasuryId: row.treasury_id,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    cheque:
      row.payment_method === 'check' && !row.endorsed_cheque_id
        ? {
            number: row.cheque_number ?? null,
            bank: row.cheque_bank ?? null,
            dueDate: row.cheque_due_date ? String(row.cheque_due_date).slice(0, 10) : null,
            status: (row.cheque_status ?? null) as 'issued' | 'cleared' | 'bounced' | null,
            statusDate: row.cheque_status_date ? String(row.cheque_status_date).slice(0, 10) : null,
          }
        : null,
    endorsedChequeId: row.endorsed_cheque_id ?? null,
    voided: row.void_date
      ? { date: toIsoDay(row.void_date), reason: row.void_reason ?? '', at: row.voided_at ?? null, by: row.voided_by ?? null }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselySupplierPaymentRepository implements SupplierPaymentRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<SupplierPayment & { supplierName: string }>> {
    const result = await pageDocuments<Selectable<SupplierPaymentsTable> & { party_name: string }>(db, LIST, filters, scope, page);
    return { ...result, rows: result.rows.map((row) => ({ ...toDomain(row), supplierName: row.party_name })) };
  }

  async list(db: Kysely<TenantDatabase>): Promise<SupplierPayment[]> {
    const rows = await db.selectFrom('supplier_payments').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listBySupplierId(db: Kysely<TenantDatabase>, supplierId: string): Promise<SupplierPayment[]> {
    const rows = await db
      .selectFrom('supplier_payments')
      .selectAll()
      .where('supplier_id', '=', supplierId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<SupplierPayment | null> {
    const row = await db.selectFrom('supplier_payments').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateSupplierPaymentRow): Promise<SupplierPayment> {
    const row = await db
      .insertInto('supplier_payments')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, treasuryId: input.treasuryId }),
        id: randomUUID(),
        payment_number: input.paymentNumber,
        supplier_id: input.supplierId,
        status: 'draft',
        payment_date: input.paymentDate,
        payment_method: input.paymentMethod,
        reference_number: input.referenceNumber,
        amount_amount: input.amount.toMinorUnits().toString(),
        amount_currency: input.amount.currency,
        settlement_discount_amount: (input.settlementDiscount?.toMinorUnits() ?? 0n).toString(),
        treasury_id: input.treasuryId,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        cheque_number: input.cheque?.number ?? null,
        cheque_bank: input.cheque?.bank ?? null,
        cheque_due_date: input.cheque?.dueDate ?? null,
        endorsed_cheque_id: input.endorsedChequeId ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: SupplierPaymentStatus,
    expectedStatus?: SupplierPaymentStatus,
  ): Promise<SupplierPayment | null> {
    const row = await db
      .updateTable('supplier_payments')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) => q.where('status', '=', expectedStatus!))
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('supplier_payments').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
