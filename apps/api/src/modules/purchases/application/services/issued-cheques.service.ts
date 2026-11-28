import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { ChequeSummaryDto, DocumentPageDto, IssuedChequeDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { localIsoDate } from '../../../../shared/time/local-date';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import { chequeSummary, pageDocuments, toDocumentPageDto, type DocumentListSpec, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';

/**
 * أوراق الدفع as a server-paged list (gap #59): supplier payments by cheque, not voided; the tabs count by cheque
 * status, the date filter is the due date, soonest due first (the cheque portfolio's order). A cheque is its
 * payment's branch.
 */
const ISSUED_CHEQUE_LIST: DocumentListSpec = {
  from: 'supplier_payments d JOIN suppliers s ON s.id = d.supplier_id LEFT JOIN treasuries t ON t.id = d.treasury_id',
  extraColumns: 's.name AS supplier_name, t.name AS treasury_name',
  dateExpr: 'd.cheque_due_date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.cheque_number', 'd.cheque_bank', 'd.payment_number', 's.name'],
  baseWhere: "d.cheque_status IS NOT NULL AND d.status <> 'voided'",
  statusExpr: 'd.cheque_status',
  orderBy: 'd.cheque_due_date ASC NULLS LAST, d.created_at DESC, d.id DESC',
  money: { amount: 'd.amount_amount', currency: 'd.amount_currency' },
};

type IssuedChequeRow = {
  id: string;
  payment_number: string;
  payment_date: string | Date | null;
  supplier_id: string;
  supplier_name: string;
  cheque_number: string | null;
  cheque_bank: string | null;
  cheque_due_date: string | Date | null;
  cheque_status: string | null;
  cheque_status_date: string | Date | null;
  amount_amount: string;
  amount_currency: string;
  treasury_name: string | null;
};

function isoDay(value: string | Date | null): string | null {
  if (!value) return null;
  return value instanceof Date ? localIsoDate(value) : String(value).slice(0, 10);
}

function toDto(r: IssuedChequeRow): IssuedChequeDto {
  return {
    id: r.id,
    paymentNumber: r.payment_number,
    paymentDate: isoDay(r.payment_date),
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    chequeNumber: r.cheque_number,
    bank: r.cheque_bank,
    dueDate: isoDay(r.cheque_due_date),
    status: r.cheque_status as IssuedChequeDto['status'],
    statusDate: isoDay(r.cheque_status_date),
    amount: { amountMinorUnits: r.amount_amount, currency: r.amount_currency },
    treasuryName: r.treasury_name,
  };
}

@Injectable()
export class IssuedChequesService {
  async page(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPageDto<IssuedChequeDto>> {
    const result = await pageDocuments<IssuedChequeRow>(db, ISSUED_CHEQUE_LIST, filters, scope, page);
    return toDocumentPageDto(result, result.rows.map(toDto), page);
  }

  /** Outstanding (issued, not cleared) per currency, due this week and overdue — for the cheques page cards. */
  summary(db: Kysely<TenantDatabase>, scope: ListScope): Promise<ChequeSummaryDto[]> {
    return chequeSummary(db, ISSUED_CHEQUE_LIST, "d.cheque_status = 'issued'", scope, localIsoDate());
  }
}
