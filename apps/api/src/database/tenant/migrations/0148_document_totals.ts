import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Stored document totals (pre-go-live gaps #82 / #59, user decision 2026-11-28; Odoo stores amount_total too).
 *
 * A financial document's totals were recomputed from all its lines on every read, so customer / supplier balances
 * and aging loaded the company's whole line history and passed every document id in one IN (…) — which breaks past
 * 65,535 documents and slows down long before. Each of the four documents now carries its totals:
 *   total_currency, net_total, table_tax_total, vat_total, withholding_total, grand_total (minor units)
 * with exactly the rule of shared/taxes documentTotals(): per line, net (stored since 0092; before that the unit price
 * × quantity, rounded) plus its stored tax amounts by kind; grand = net + table + VAT − withholding.
 *
 * Postgres keeps them: a statement-level trigger on each line table recomputes the touched documents after every
 * insert / update / delete of lines, whichever code path wrote them, so they can't drift. Existing documents are
 * filled once here. A document with no lines has NULL totals. document_totals_mismatches() lists any document whose
 * stored total no longer matches its lines, for the integrity page.
 */
interface Doc {
  header: string;
  lines: string;
  fk: string;
  /** Line net when net_amount is NULL (lines before 0092). */
  legacyNet: string;
  /** Where the currency comes from. */
  currency: string;
  prefix: string;
}

const DOCS: Doc[] = [
  {
    header: 'sales_invoices',
    lines: 'sales_invoice_lines',
    fk: 'sales_invoice_id',
    legacyNet: 'ROUND(l.unit_price_amount::numeric * l.quantity_invoiced)',
    currency: 'MIN(l.unit_price_currency)',
    prefix: 'sales_invoice',
  },
  {
    header: 'sales_credit_notes',
    lines: 'sales_credit_note_lines',
    fk: 'sales_credit_note_id',
    legacyNet: 'ROUND(l.unit_price_amount::numeric * l.quantity)',
    currency: '(SELECT h.currency FROM sales_credit_notes h WHERE h.id = l.sales_credit_note_id LIMIT 1)',
    prefix: 'sales_credit_note',
  },
  {
    header: 'purchase_invoices',
    lines: 'purchase_invoice_lines',
    fk: 'purchase_invoice_id',
    legacyNet: 'ROUND(l.unit_price_amount::numeric * l.quantity_invoiced)',
    currency: 'MIN(l.unit_price_currency)',
    prefix: 'purchase_invoice',
  },
  {
    header: 'purchase_debit_notes',
    lines: 'purchase_debit_note_lines',
    fk: 'purchase_debit_note_id',
    legacyNet: '0',
    currency: '(SELECT h.currency FROM purchase_debit_notes h WHERE h.id = l.purchase_debit_note_id LIMIT 1)',
    prefix: 'purchase_debit_note',
  },
];

/** Tax amount of one kind ('table', 'vat', or anything else = withholding) in a line's snapshot. */
function taxSum(kindCondition: string): string {
  return `COALESCE((SELECT SUM((x->>'amountMinorUnits')::bigint) FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(l.taxes) = 'array' THEN l.taxes ELSE '[]'::jsonb END) x WHERE ${kindCondition}), 0)`;
}

const migration: TenantMigration = {
  name: '0148_document_totals',
  async up(db) {
    for (const doc of DOCS) {
      await sql`
        ALTER TABLE ${sql.table(doc.header)}
          ADD COLUMN total_currency TEXT,
          ADD COLUMN net_total BIGINT,
          ADD COLUMN table_tax_total BIGINT,
          ADD COLUMN vat_total BIGINT,
          ADD COLUMN withholding_total BIGINT,
          ADD COLUMN grand_total BIGINT
      `.execute(db);

      // The one place the rule lives: recompute the given documents from their lines.
      await sql
        .raw(
          `
        CREATE OR REPLACE FUNCTION ${doc.prefix}_refresh_totals(ids uuid[]) RETURNS void
        LANGUAGE sql AS $fn$
          WITH agg AS (
            SELECT l.${doc.fk} AS id,
                   ${doc.currency} AS currency,
                   SUM(COALESCE(l.net_amount, ${doc.legacyNet}))::bigint AS net,
                   SUM(${taxSum(`x->>'kind' = 'table'`)})::bigint AS tbl,
                   SUM(${taxSum(`x->>'kind' = 'vat'`)})::bigint AS vat,
                   SUM(${taxSum(`x->>'kind' NOT IN ('table', 'vat')`)})::bigint AS wh
            FROM ${doc.lines} l
            WHERE l.${doc.fk} = ANY(ids)
            GROUP BY l.${doc.fk}
          )
          UPDATE ${doc.header} h SET
            total_currency = agg.currency,
            net_total = agg.net,
            table_tax_total = agg.tbl,
            vat_total = agg.vat,
            withholding_total = agg.wh,
            grand_total = agg.net + agg.tbl + agg.vat - agg.wh
          FROM unnest(ids) AS target(id)
          LEFT JOIN agg ON agg.id = target.id
          WHERE h.id = target.id
        $fn$
      `,
        )
        .execute(db);

      // One trigger function, three statement-level triggers (each names its transition table changed_rows).
      await sql
        .raw(
          `
        CREATE OR REPLACE FUNCTION ${doc.prefix}_lines_changed() RETURNS trigger
        LANGUAGE plpgsql AS $fn$
        BEGIN
          PERFORM ${doc.prefix}_refresh_totals(ARRAY(SELECT DISTINCT ${doc.fk} FROM changed_rows WHERE ${doc.fk} IS NOT NULL));
          RETURN NULL;
        END;
        $fn$
      `,
        )
        .execute(db);
      for (const [event, table] of [
        ['INSERT', 'NEW'],
        ['UPDATE', 'NEW'],
        ['DELETE', 'OLD'],
      ] as const) {
        await sql
          .raw(
            `CREATE TRIGGER ${doc.prefix}_totals_on_${event.toLowerCase()}
             AFTER ${event} ON ${doc.lines}
             REFERENCING ${table} TABLE AS changed_rows
             FOR EACH STATEMENT EXECUTE FUNCTION ${doc.prefix}_lines_changed()`,
          )
          .execute(db);
      }

      // Existing documents, once.
      await sql.raw(`SELECT ${doc.prefix}_refresh_totals(ARRAY(SELECT id FROM ${doc.header}))`).execute(db);
    }

    // For the integrity page: documents whose stored grand total differs from their lines (should never happen
    // while the triggers stand). Same rule as above, built from the same pieces.
    const parts = DOCS.map(
      (doc) => `
      SELECT '${doc.prefix}'::text AS document_type, h.id, h.grand_total AS stored, calc.expected
      FROM ${doc.header} h
      LEFT JOIN LATERAL (
        SELECT (SUM(COALESCE(l.net_amount, ${doc.legacyNet}))
              + SUM(${taxSum(`x->>'kind' = 'table'`)}) + SUM(${taxSum(`x->>'kind' = 'vat'`)})
              - SUM(${taxSum(`x->>'kind' NOT IN ('table', 'vat')`)}))::bigint AS expected
        FROM ${doc.lines} l WHERE l.${doc.fk} = h.id
      ) calc ON true
      WHERE h.grand_total IS DISTINCT FROM calc.expected`,
    );
    await sql
      .raw(
        `CREATE OR REPLACE FUNCTION document_totals_mismatches()
         RETURNS TABLE (document_type text, id uuid, stored bigint, expected bigint)
         LANGUAGE sql STABLE AS $fn$ ${parts.join(' UNION ALL ')} $fn$`,
      )
      .execute(db);
  },
};

export default migration;
