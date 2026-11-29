import { sql, type Kysely } from 'kysely';
import type { CommissionBasisDto, CommissionDocumentDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';

/**
 * What each rep's commission rate applies to for one month (migration 0157), in the company
 * currency (documents in another currency are left out, as in the sales analysis report):
 *
 *  - 'invoiced': posted invoices of the rep dated in the month, before tax (stored net_total, after
 *    line discounts), minus credit notes dated in the month (their return's date), whose rep is the
 *    rep of the order's first posted invoice, else the order's own rep — the sales analysis rule.
 *    A return in a later month lowers that later month (the commission is never re-opened).
 *  - 'collected': posted receipts dated in the month, the cash part of each allocation to one of the
 *    rep's posted invoices (allocated − settlement discount), taken at the invoice's pre-tax share
 *    (× net ÷ grand total). A receipt voided or bounced before the sheet is approved stops counting;
 *    one voided after approval is not clawed back.
 */
export interface RepBase {
  baseMinor: bigint;
  documentCount: number;
  /** branch id ('' = none) → base. */
  byBranch: Map<string, bigint>;
  documents: CommissionDocumentDto[];
}

export async function commissionBases(
  db: Kysely<TenantDatabase>,
  input: { month: string; currency: string; reps: { id: string; basis: CommissionBasisDto }[] },
): Promise<Map<string, RepBase>> {
  const result = new Map<string, RepBase>();
  const invoicedReps = input.reps.filter((r) => r.basis === 'invoiced').map((r) => r.id);
  const collectedReps = input.reps.filter((r) => r.basis === 'collected').map((r) => r.id);
  for (const rep of input.reps) result.set(rep.id, { baseMinor: 0n, documentCount: 0, byBranch: new Map(), documents: [] });
  const from = input.month;
  const add = (repId: string, branchId: string | null, doc: CommissionDocumentDto) => {
    const base = result.get(repId);
    if (!base) return;
    const amount = BigInt(doc.baseMinorUnits);
    base.baseMinor += amount;
    base.documentCount += 1;
    const key = branchId ?? '';
    base.byBranch.set(key, (base.byBranch.get(key) ?? 0n) + amount);
    base.documents.push(doc);
  };

  if (invoicedReps.length > 0) {
    const invoices = (
      await sql<{ id: string; number: string; doc_date: string; customer_name: string; branch_id: string | null; rep_id: string; net: string }>`
        SELECT si.id, si.invoice_number AS number,
               to_char(COALESCE(si.invoice_date::date, si.created_at::date), 'YYYY-MM-DD') AS doc_date,
               c.name AS customer_name, si.branch_id, si.sales_rep_id AS rep_id, si.net_total::text AS net
          FROM sales_invoices si
          JOIN sales_orders so ON so.id = si.sales_order_id
          JOIN customers c ON c.id = so.customer_id
         WHERE si.status = 'posted'
           AND si.sales_rep_id = ANY(${invoicedReps}::uuid[])
           AND si.net_total IS NOT NULL
           AND si.total_currency = ${input.currency}
           AND COALESCE(si.invoice_date::date, si.created_at::date) >= ${from}::date
           AND COALESCE(si.invoice_date::date, si.created_at::date) < (${from}::date + INTERVAL '1 month')
         ORDER BY doc_date, si.invoice_number
      `.execute(db)
    ).rows;
    for (const row of invoices) {
      add(row.rep_id, row.branch_id, {
        kind: 'invoice',
        id: row.id,
        number: row.number,
        date: row.doc_date,
        customerName: row.customer_name,
        baseMinorUnits: row.net,
        invoiceNumber: null,
      });
    }

    const notes = (
      await sql<{ id: string; number: string; doc_date: string; customer_name: string; branch_id: string | null; rep_id: string; net: string }>`
        WITH notes AS (
          SELECT cn.id, cn.credit_note_number AS number, cn.customer_id, cn.branch_id, cn.net_total,
                 COALESCE(sr.return_date::date, (cn.created_at AT TIME ZONE 'Africa/Cairo')::date) AS doc_date,
                 COALESCE(
                   (SELECT si.sales_rep_id FROM sales_invoices si
                     WHERE si.sales_order_id = d.sales_order_id AND si.status = 'posted'
                     ORDER BY si.created_at LIMIT 1),
                   so.sales_rep_id
                 ) AS rep_id
            FROM sales_credit_notes cn
            JOIN sales_returns sr ON sr.id = cn.sales_return_id
            JOIN deliveries d ON d.id = sr.delivery_id
            JOIN sales_orders so ON so.id = d.sales_order_id
           WHERE cn.currency = ${input.currency} AND cn.net_total IS NOT NULL
        )
        SELECT n.id, n.number, to_char(n.doc_date, 'YYYY-MM-DD') AS doc_date, c.name AS customer_name,
               n.branch_id, n.rep_id, (-n.net_total)::text AS net
          FROM notes n
          JOIN customers c ON c.id = n.customer_id
         WHERE n.rep_id = ANY(${invoicedReps}::uuid[])
           AND n.doc_date >= ${from}::date AND n.doc_date < (${from}::date + INTERVAL '1 month')
         ORDER BY n.doc_date, n.number
      `.execute(db)
    ).rows;
    for (const row of notes) {
      add(row.rep_id, row.branch_id, {
        kind: 'credit_note',
        id: row.id,
        number: row.number,
        date: row.doc_date,
        customerName: row.customer_name,
        baseMinorUnits: row.net,
        invoiceNumber: null,
      });
    }
  }

  if (collectedReps.length > 0) {
    const receipts = (
      await sql<{
        id: string;
        number: string;
        doc_date: string;
        customer_name: string;
        branch_id: string | null;
        rep_id: string;
        invoice_number: string;
        cash: string;
        net: string | null;
        grand: string | null;
      }>`
        SELECT p.id, p.payment_number AS number, to_char(p.payment_date, 'YYYY-MM-DD') AS doc_date, c.name AS customer_name,
               si.branch_id, si.sales_rep_id AS rep_id, si.invoice_number,
               (a.allocated_amount_amount - a.settlement_discount_amount)::text AS cash,
               si.net_total::text AS net, si.grand_total::text AS grand
          FROM payment_allocations a
          JOIN payments_received p ON p.id = a.payment_received_id
          JOIN sales_invoices si ON si.id = a.sales_invoice_id
          JOIN customers c ON c.id = p.customer_id
         WHERE p.status = 'posted'
           AND si.status = 'posted'
           AND si.sales_rep_id = ANY(${collectedReps}::uuid[])
           AND a.allocated_amount_currency = ${input.currency}
           AND p.payment_date >= ${from}::date AND p.payment_date < (${from}::date + INTERVAL '1 month')
         ORDER BY p.payment_date, p.payment_number
      `.execute(db)
    ).rows;
    for (const row of receipts) {
      const cash = BigInt(row.cash);
      if (cash <= 0n) continue;
      add(row.rep_id, row.branch_id, {
        kind: 'receipt',
        id: row.id,
        number: row.number,
        date: row.doc_date,
        customerName: row.customer_name,
        baseMinorUnits: preTaxShare(cash, row.net, row.grand).toString(),
        invoiceNumber: row.invoice_number,
      });
    }
  }
  return result;
}

/** cash × net ÷ grand, half up; the whole cash when the invoice carries no tax figures. */
export function preTaxShare(cash: bigint, net: string | null, grand: string | null): bigint {
  if (net === null || grand === null) return cash;
  const n = BigInt(net);
  const g = BigInt(grand);
  if (g <= 0n || n === g) return cash;
  return (cash * n * 2n + g) / (2n * g);
}
