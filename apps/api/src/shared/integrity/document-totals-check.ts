import { sql, type Kysely } from 'kysely';
import type { DocumentTotalMismatchDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../database/tenant/kysely-client';

/** Each document type's table and number column, to name a mismatching document. */
const NUMBERS: Record<DocumentTotalMismatchDto['documentType'], { table: string; column: string }> = {
  sales_invoice: { table: 'sales_invoices', column: 'invoice_number' },
  sales_credit_note: { table: 'sales_credit_notes', column: 'credit_note_number' },
  purchase_invoice: { table: 'purchase_invoices', column: 'invoice_number' },
  purchase_debit_note: { table: 'purchase_debit_notes', column: 'debit_note_number' },
};

/**
 * Gap #82 (migration 0148): documents whose stored totals no longer match their lines, from the database function
 * built on the same rule as the triggers that keep them. Empty while the triggers stand; shown on the integrity page.
 */
export async function documentTotalMismatches(db: Kysely<TenantDatabase>, limit = 200): Promise<DocumentTotalMismatchDto[]> {
  const rows = await sql<{ document_type: DocumentTotalMismatchDto['documentType']; id: string; stored: string | null; expected: string | null }>`
    SELECT document_type, id, stored::text AS stored, expected::text AS expected FROM document_totals_mismatches() LIMIT ${limit}
  `.execute(db);
  const out: DocumentTotalMismatchDto[] = [];
  for (const row of rows.rows) {
    const { table, column } = NUMBERS[row.document_type];
    const numbered = await sql<{ number: string }>`SELECT ${sql.ref(column)} AS number FROM ${sql.table(table)} WHERE id = ${row.id}`.execute(db);
    out.push({
      documentType: row.document_type,
      documentId: row.id,
      number: numbered.rows[0]?.number ?? null,
      storedMinorUnits: row.stored,
      expectedMinorUnits: row.expected,
    });
  }
  return out;
}
