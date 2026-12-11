import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { UnpostedDocumentDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';

type DocumentType = UnpostedDocumentDto['documentType'];

/**
 * A7 (accounting review): every financial document that reached the books through the outbox, with the
 * source_reference_type its journal entry carries. `where` keeps only documents that must have an entry:
 * posted (a void / reversal keeps the original entry and adds its reverse) and not of zero value.
 */
const DOCUMENTS: { type: DocumentType; table: string; number: string; date: RawBuilder<unknown>; where: RawBuilder<unknown> }[] = [
  { type: 'sales_invoice', table: 'sales_invoices', number: 'invoice_number', date: sql`d.invoice_date`, where: sql`d.status = 'posted' AND COALESCE(d.grand_total, 0) <> 0` },
  { type: 'sales_credit_note', table: 'sales_credit_notes', number: 'credit_note_number', date: sql`d.created_at::date`, where: sql`COALESCE(d.grand_total, 0) <> 0` },
  { type: 'payment_received', table: 'payments_received', number: 'payment_number', date: sql`d.payment_date`, where: sql`d.status IN ('posted', 'bounced', 'voided') AND d.amount_amount <> 0` },
  { type: 'financial_credit_note', table: 'financial_credit_notes', number: 'note_number', date: sql`d.note_date`, where: sql`d.status IN ('posted', 'voided') AND d.total_amount <> 0` },
  { type: 'purchase_invoice', table: 'purchase_invoices', number: 'invoice_number', date: sql`d.invoice_date`, where: sql`d.status = 'posted' AND COALESCE(d.grand_total, 0) <> 0` },
  { type: 'purchase_debit_note', table: 'purchase_debit_notes', number: 'debit_note_number', date: sql`d.debit_note_date`, where: sql`COALESCE(d.grand_total, 0) <> 0` },
  { type: 'supplier_payment', table: 'supplier_payments', number: 'payment_number', date: sql`d.payment_date`, where: sql`d.status IN ('posted', 'bounced', 'voided') AND d.amount_amount <> 0` },
  { type: 'financial_debit_note', table: 'financial_debit_notes', number: 'note_number', date: sql`d.note_date`, where: sql`d.status IN ('posted', 'voided') AND d.total_amount <> 0` },
  // A transfer between treasuries that share one ledger account moves nothing in the books.
  { type: 'treasury_voucher', table: 'treasury_vouchers', number: 'voucher_number', date: sql`d.voucher_date`, where: sql`d.kind <> 'transfer' AND d.amount <> 0` },
  {
    type: 'commission_sheet',
    table: 'commission_sheets',
    number: 'number',
    date: sql`d.month`,
    where: sql`d.status IN ('approved', 'voided') AND d.approved_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM commission_sheet_lines x WHERE x.sheet_id = d.id AND x.commission_minor <> 0)`,
  },
  { type: 'commission_payment', table: 'commission_payments', number: 'number', date: sql`d.paid_on`, where: sql`d.amount_minor <> 0` },
  { type: 'hr_payroll', table: 'hr_payroll_runs', number: 'number', date: sql`d.created_at::date`, where: sql`d.status IN ('posted', 'paid', 'reversed')` },
  { type: 'hr_payroll_payment', table: 'hr_payroll_payments', number: 'number', date: sql`d.paid_on`, where: sql`d.amount_minor <> 0` },
];

/**
 * Posted documents with no journal entry naming them (any status, so an entry held for review counts).
 * Each carries the latest outbox event about it: 'failed' explains the gap, 'pending' / 'processing'
 * means the worker has not reached it yet; none at all means the document never asked to be posted.
 */
export async function unpostedDocuments(db: Kysely<TenantDatabase>, limit = 200): Promise<UnpostedDocumentDto[]> {
  const selects = DOCUMENTS.map(
    (doc) => sql`
      SELECT ${doc.type}::text AS document_type, d.id::text AS id, d.${sql.ref(doc.number)}::text AS number, (${doc.date})::text AS date
        FROM ${sql.table(doc.table)} d
       WHERE ${doc.where}
         AND NOT EXISTS (
           SELECT 1 FROM journal_entries e WHERE e.source_reference_type = ${doc.type} AND e.source_reference_id = d.id
         )`,
  );
  const rows = await sql<{
    document_type: DocumentType;
    id: string;
    number: string | null;
    date: string | null;
    outbox_status: UnpostedDocumentDto['outboxStatus'];
    outbox_error: string | null;
  }>`
    SELECT u.document_type, u.id, u.number, u.date, o.status AS outbox_status, o.last_error AS outbox_error
      FROM (${sql.join(selects, sql` UNION ALL `)}) u
      LEFT JOIN LATERAL (
        SELECT status, last_error FROM outbox_events
         WHERE payload->>'entityId' = u.id
         ORDER BY created_at DESC
         LIMIT 1
      ) o ON TRUE
     ORDER BY u.date NULLS LAST, u.document_type, u.number
     LIMIT ${limit}
  `.execute(db);
  return rows.rows.map((r) => ({
    documentType: r.document_type,
    documentId: r.id,
    number: r.number,
    date: r.date ? r.date.slice(0, 10) : null,
    outboxStatus: r.outbox_status,
    outboxError: r.outbox_error,
  }));
}
