import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { DocumentPageDto, PurchaseDebitNoteRegisterRowDto, PurchaseInvoiceRegisterPageDto, PurchaseInvoiceRegisterRowDto } from '@erp-platform/contracts';
import { pageDocuments, toDocumentPageDto, type DocumentListSpec, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { addDays } from '../../../../shared/statements/account-statement';
import { branchCondition, type ListScope } from '../../../../shared/list-scope/list-scope';
import { localIsoDate } from '../../../../shared/time/local-date';

export interface PurchaseInvoiceRegisterFilters {
  supplierId?: string;
  status?: string;
  /** Posted invoices with something still owed. */
  openOnly?: boolean;
  fromDate?: string;
  toDate?: string;
  branchId?: string;
  /** Our number, the supplier's number, or the supplier's name contains… */
  q?: string;
  sort?: 'newest' | 'oldest' | 'total_desc' | 'outstanding_desc';
  /** Branch limits, applied in SQL (gap #59). */
  scope?: ListScope;
}

type Row = {
  id: string;
  branch_id: string | null;
  invoice_number: string;
  supplier_invoice_number: string | null;
  status: string;
  invoice_date: string | Date | null;
  due_date: string | Date | null;
  purchase_order_id: string;
  created_at: Date;
  supplier_id: string;
  supplier_name: string;
  payment_terms_days: number | null;
  currency: string | null;
  total: string;
  paid: string;
  debited: string;
  outstanding: string;
};

const MAX_ROWS = 2000;

const ORDER_BY: Record<NonNullable<PurchaseInvoiceRegisterFilters['sort']>, string> = {
  newest: 'created_at DESC, id DESC',
  oldest: 'created_at ASC, id ASC',
  total_desc: 'total::bigint DESC, created_at DESC, id DESC',
  outstanding_desc: 'outstanding::bigint DESC, created_at DESC, id DESC',
};

function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** YYYY-MM-DD of a DATE column (pg may hand it back as a local-midnight Date). */
function calendarDate(value: string | Date | null): string | null {
  if (value === null) return null;
  return typeof value === 'string' ? value.slice(0, 10) : localIsoDate(value);
}

/**
 * The purchase-invoice register (gap #83): invoices with supplier and money state, in one SQL query over stored
 * totals (migration 0148) — the same rule as readPurchaseInvoiceBalances / spreadDebitNoteCredits:
 *   paid     = posted supplier-payment allocations + posted financial debit-note allocations (in the invoice's currency);
 *   debited  = the order's purchase debit notes (returns), spread over its posted invoices by date, then entry, oldest
 *              first — none when the notes are in another currency than the invoice;
 *   open     = total − paid − debited, never below zero, posted invoices only.
 */
/**
 * Both kinds of supplier debit note in one list (like the sales side): notes issued by a purchase return (stored
 * totals, migration 0148; no status) and financial notes (migration 0143). The tabs count by kind.
 */
const DEBIT_NOTE_LIST: DocumentListSpec = {
  from: `(SELECT 'return'::text AS kind, n.id, n.debit_note_number AS number, n.debit_note_date AS doc_date, n.created_at,
                 n.branch_id, n.supplier_id, r.return_number AS source, n.currency, COALESCE(n.grand_total, 0) AS total,
                 NULL::text AS status
          FROM purchase_debit_notes n JOIN purchase_returns r ON r.id = n.purchase_return_id
          UNION ALL
          SELECT 'financial'::text, f.id, f.note_number, f.note_date, f.created_at, f.branch_id, f.supplier_id, f.reason,
                 f.currency, f.total_amount::bigint, f.status
          FROM financial_debit_notes f) d
    JOIN suppliers s ON s.id = d.supplier_id`,
  extraColumns: 's.name AS supplier_name',
  dateExpr: 'd.doc_date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.number', 'd.source', 's.name'],
  statusExpr: 'd.kind',
  money: { amount: 'd.total', currency: 'd.currency' },
};

@Injectable()
export class PurchaseInvoiceRegisterService {
  private registerSql(filters: PurchaseInvoiceRegisterFilters) {
    const scope = filters.scope ?? { branchIds: null, mainBranchId: null };
    const where: RawBuilder<boolean>[] = [branchCondition(scope, 'pi.branch_id')];
    if (filters.supplierId) where.push(sql<boolean>`po.supplier_id = ${filters.supplierId}::uuid`);
    // A cancelled (voided) posted invoice keeps status 'posted' (netted to zero by its reversal):
    // the register shows it, filters it and counts it as cancelled.
    const status = sql`(CASE WHEN pi.void_date IS NOT NULL THEN 'cancelled' ELSE pi.status END)`;
    if (filters.status) where.push(sql<boolean>`${status} = ${filters.status}`);
    if (filters.branchId) where.push(branchCondition({ branchIds: [filters.branchId], mainBranchId: scope.mainBranchId }, 'pi.branch_id'));
    if (filters.openOnly) where.push(sql<boolean>`${status} = 'posted'`);
    if (filters.fromDate) where.push(sql<boolean>`COALESCE(pi.invoice_date, pi.created_at::date) >= ${filters.fromDate}::date`);
    if (filters.toDate) where.push(sql<boolean>`COALESCE(pi.invoice_date, pi.created_at::date) <= ${filters.toDate}::date`);
    if (filters.q) {
      const like = containsPattern(filters.q);
      where.push(sql<boolean>`(pi.invoice_number ILIKE ${like} OR pi.supplier_invoice_number ILIKE ${like} OR s.name ILIKE ${like})`);
    }
    const paid = (invoice: string, currency: string) => sql`(
        COALESCE((SELECT SUM(a.allocated_amount_amount) FROM supplier_payment_allocations a
          JOIN supplier_payments p ON p.id = a.supplier_payment_id
          WHERE p.status = 'posted' AND a.purchase_invoice_id = ${sql.raw(invoice)} AND a.allocated_amount_currency = ${sql.raw(currency)}), 0)
      + COALESCE((SELECT SUM(a.amount) FROM financial_debit_note_allocations a
          JOIN financial_debit_notes n ON n.id = a.financial_debit_note_id
          WHERE n.status = 'posted' AND a.purchase_invoice_id = ${sql.raw(invoice)} AND n.currency = ${sql.raw(currency)}), 0))`;
    return sql<Row>`
      WITH base AS (
        SELECT pi.id, pi.branch_id, pi.invoice_number, pi.supplier_invoice_number, ${status} AS status, pi.invoice_date, pi.due_date,
               pi.purchase_order_id, pi.created_at, po.supplier_id, s.name AS supplier_name, s.payment_terms_days,
               pi.total_currency AS currency, COALESCE(pi.grand_total, 0) AS total,
               CASE WHEN ${status} = 'posted' THEN ${paid('pi.id', 'pi.total_currency')} ELSE 0 END AS paid
        FROM purchase_invoices pi
        JOIN purchase_orders po ON po.id = pi.purchase_order_id
        JOIN suppliers s ON s.id = po.supplier_id
        WHERE ${sql.join(where, sql` AND `)}
      ),
      order_credit AS (
        -- Per order, through the debit-note lines' order lines: net + table tax + VAT − withholding of each line.
        SELECT pol.purchase_order_id, MIN(n.currency) AS currency, COUNT(DISTINCT n.currency) AS currencies,
               SUM(l.net_amount
                 + COALESCE((SELECT SUM((x->>'amountMinorUnits')::bigint) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.taxes) = 'array' THEN l.taxes ELSE '[]'::jsonb END) x WHERE x->>'kind' IN ('table', 'vat')), 0)
                 - COALESCE((SELECT SUM((x->>'amountMinorUnits')::bigint) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.taxes) = 'array' THEN l.taxes ELSE '[]'::jsonb END) x WHERE x->>'kind' NOT IN ('table', 'vat')), 0)
               ) AS credit
        FROM purchase_debit_note_lines l
        JOIN purchase_debit_notes n ON n.id = l.purchase_debit_note_id
        JOIN purchase_order_lines pol ON pol.id = l.purchase_order_line_id
        WHERE pol.purchase_order_id IN (SELECT purchase_order_id FROM base WHERE status = 'posted')
        GROUP BY pol.purchase_order_id
      ),
      posted AS (
        SELECT pi.id, pi.purchase_order_id, COALESCE(pi.invoice_date, pi.created_at::date) AS doc_date, pi.created_at,
               CASE WHEN oc.currency IS DISTINCT FROM pi.total_currency OR oc.currencies > 1 THEN 0
                    ELSE GREATEST(COALESCE(pi.grand_total, 0) - ${paid('pi.id', 'pi.total_currency')}, 0) END AS unpaid
        FROM purchase_invoices pi
        JOIN order_credit oc ON oc.purchase_order_id = pi.purchase_order_id
        WHERE pi.status = 'posted' AND pi.void_date IS NULL AND pi.grand_total IS NOT NULL
      ),
      spread AS (
        SELECT p.id,
               GREATEST(0, LEAST(p.unpaid, oc.credit - COALESCE(SUM(p.unpaid) OVER (
                 PARTITION BY p.purchase_order_id ORDER BY p.doc_date, p.created_at, p.id
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))) AS debited
        FROM posted p JOIN order_credit oc ON oc.purchase_order_id = p.purchase_order_id
      )
      SELECT b.id, b.branch_id, b.invoice_number, b.supplier_invoice_number, b.status, b.invoice_date, b.due_date,
             b.purchase_order_id, b.created_at, b.supplier_id, b.supplier_name, b.payment_terms_days, b.currency,
             b.total::text AS total, b.paid::text AS paid,
             (CASE WHEN b.status = 'posted' THEN COALESCE(s.debited, 0) ELSE 0 END)::text AS debited,
             (CASE WHEN b.status = 'posted' THEN GREATEST(b.total - b.paid - COALESCE(s.debited, 0), 0) ELSE 0 END)::text AS outstanding
      FROM base b LEFT JOIN spread s ON s.id = b.id`;
  }

  private filteredSql(filters: PurchaseInvoiceRegisterFilters) {
    return sql<Row>`SELECT * FROM (${this.registerSql(filters)}) r WHERE ${filters.openOnly ? sql`r.outstanding::bigint > 0` : sql`TRUE`}`;
  }

  /** The plain list (pickers, a supplier's invoices): newest first, at most 2,000. */
  async invoices(db: Kysely<TenantDatabase>, filters: PurchaseInvoiceRegisterFilters = {}): Promise<PurchaseInvoiceRegisterRowDto[]> {
    const rows = await sql<Row>`
      SELECT * FROM (${this.filteredSql(filters)}) f ORDER BY ${sql.raw(ORDER_BY[filters.sort ?? 'newest'])} LIMIT ${MAX_ROWS}`.execute(db);
    return rows.rows.map(toDto);
  }

  /** One page, with the size and money totals of the whole filtered result. */
  async invoicePage(
    db: Kysely<TenantDatabase>,
    filters: PurchaseInvoiceRegisterFilters,
    page: { limit: number; offset: number },
  ): Promise<PurchaseInvoiceRegisterPageDto> {
    const filtered = this.filteredSql(filters);
    const unfiltered = this.registerSql({ ...filters, status: undefined, openOnly: false });
    const [rows, totals, counts] = await Promise.all([
      sql<Row>`
        SELECT * FROM (${filtered}) f ORDER BY ${sql.raw(ORDER_BY[filters.sort ?? 'newest'])} LIMIT ${page.limit} OFFSET ${page.offset}`.execute(db),
      sql<{ currency: string | null; count: string; total: string; outstanding: string }>`
        SELECT currency, COUNT(*)::text AS count, SUM(total::bigint)::text AS total, SUM(outstanding::bigint)::text AS outstanding
        FROM (${filtered}) f GROUP BY currency ORDER BY COUNT(*) DESC`.execute(db),
      sql<{ all: string; draft: string; posted: string; cancelled: string; unpaid: string }>`
        SELECT COUNT(*)::text AS "all", COUNT(*) FILTER (WHERE status = 'draft')::text AS draft,
               COUNT(*) FILTER (WHERE status = 'posted')::text AS posted, COUNT(*) FILTER (WHERE status = 'cancelled')::text AS cancelled,
               COUNT(*) FILTER (WHERE status = 'posted' AND outstanding::bigint > 0)::text AS unpaid
        FROM (${unfiltered}) u`.execute(db),
    ]);
    const c = counts.rows[0]!;
    return {
      statusCounts: { all: Number(c.all), draft: Number(c.draft), posted: Number(c.posted), cancelled: Number(c.cancelled), unpaid: Number(c.unpaid) },
      items: rows.rows.map(toDto),
      total: totals.rows.reduce((sum, row) => sum + Number(row.count), 0),
      limit: page.limit,
      offset: page.offset,
      totals: totals.rows
        .filter((row) => row.currency !== null)
        .map((row) => ({ currency: row.currency!, count: Number(row.count), totalMinorUnits: row.total, outstandingMinorUnits: row.outstanding })),
    };
  }

  /** One page of the debit notes of both kinds (gap #59); `status` is the kind tab ('return' / 'financial'). */
  async debitNotePage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPageDto<PurchaseDebitNoteRegisterRowDto>> {
    const result = await pageDocuments<{
      kind: 'return' | 'financial';
      id: string;
      number: string;
      doc_date: string | Date;
      branch_id: string | null;
      supplier_id: string;
      supplier_name: string;
      source: string;
      currency: string;
      total: string;
      status: string | null;
      created_at: Date;
    }>(db, DEBIT_NOTE_LIST, filters, scope, page);
    return toDocumentPageDto(
      result,
      result.rows.map((row) => ({
        kind: row.kind,
        id: row.id,
        number: row.number,
        date: row.doc_date instanceof Date ? localIsoDate(row.doc_date) : String(row.doc_date).slice(0, 10),
        branchId: row.branch_id,
        supplierId: row.supplier_id,
        supplierName: row.supplier_name,
        source: row.source,
        currency: row.currency,
        totalMinorUnits: String(row.total),
        status: row.status as PurchaseDebitNoteRegisterRowDto['status'],
        createdAt: row.created_at,
      })),
      page,
    );
  }
}

function toDto(row: Row): PurchaseInvoiceRegisterRowDto {
  const today = localIsoDate();
  const invoiceDate = calendarDate(row.invoice_date);
  const date = invoiceDate ?? localIsoDate(row.created_at);
  const dueDate = calendarDate(row.due_date) ?? (row.payment_terms_days ? addDays(date, row.payment_terms_days) : row.status === 'posted' ? date : null);
  const outstanding = BigInt(row.outstanding);
  return {
    id: row.id,
    branchId: row.branch_id,
    invoiceNumber: row.invoice_number,
    supplierInvoiceNumber: row.supplier_invoice_number,
    status: row.status as PurchaseInvoiceRegisterRowDto['status'],
    invoiceDate,
    dueDate,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    purchaseOrderId: row.purchase_order_id,
    currency: row.currency ?? '',
    totalMinorUnits: row.total,
    paidMinorUnits: row.paid,
    debitedMinorUnits: row.debited,
    outstandingMinorUnits: row.outstanding,
    overdueDays: outstanding > 0n && dueDate && dueDate < today ? Math.round((Date.parse(today) - Date.parse(dueDate)) / 86_400_000) : 0,
    createdAt: row.created_at,
  };
}
