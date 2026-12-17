import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CustomerAccountSummaryDto,
  DocumentPageDto,
  PaymentReceivedRegisterRowDto,
  SalesCreditNoteRegisterRowDto,
  SalesInvoiceRegisterPageDto,
  SalesInvoiceRegisterRowDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { localIsoDate } from '../../../../shared/time/local-date';
import { addDays } from '../../../../shared/statements/account-statement';
import { earliestUnpaidDueDate } from '../../domain/sales-invoice-installments';
import { CustomerLedgerSource, groupBy } from '../../infrastructure/statements/customer-ledger.source';
import { branchCondition, ownRecordsCondition, type ListScope } from '../../../../shared/list-scope/list-scope';
import { pageDocuments, toDocumentPageDto, type DocumentListSpec, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';

export interface InvoiceRegisterFilters {
  customerId?: string;
  status?: string;
  /** Posted invoices with something still to collect. */
  openOnly?: boolean;
  fromDate?: string;
  toDate?: string;
  /** Only these orders' invoices. */
  salesOrderIds?: string[];
  /** Only these invoices. */
  invoiceIds?: string[];
  /** Invoices of this sales rep (migration 0110). */
  salesRepId?: string;
  /** Invoices on no rep. */
  withoutRep?: boolean;
  branchId?: string;
  /** Invoice number or customer name contains… */
  q?: string;
  sort?: 'newest' | 'oldest' | 'total_desc' | 'outstanding_desc';
  /** Branch and own-records limits, applied in SQL (gap #59). */
  scope?: ListScope;
}

const MAX_ROWS = 2000;

type RegisterRow = {
  id: string;
  branch_id: string | null;
  invoice_number: string;
  sales_rep_id: string | null;
  sales_rep_name: string | null;
  status: string;
  invoice_date: string | null;
  due_date: string | null;
  sales_order_id: string;
  created_at: Date;
  customer_id: string;
  customer_name: string;
  payment_terms_days: number | null;
  currency: string | null;
  total: string;
  paid: string;
  credited: string;
  outstanding: string;
};

const ORDER_BY: Record<NonNullable<InvoiceRegisterFilters['sort']>, string> = {
  newest: 'created_at DESC, id DESC',
  oldest: 'created_at ASC, id ASC',
  total_desc: 'total::bigint DESC, created_at DESC, id DESC',
  outstanding_desc: 'outstanding::bigint DESC, created_at DESC, id DESC',
};

/** Receipts with their customer and allocated amount; "unallocated" = posted with money not yet applied. */
const PAYMENT_LIST: DocumentListSpec = {
  from: `payments_received d JOIN customers c ON c.id = d.customer_id
    LEFT JOIN LATERAL (SELECT COALESCE(SUM(pa.allocated_amount_amount), 0) AS allocated
                       FROM payment_allocations pa WHERE pa.payment_received_id = d.id) al ON TRUE
    LEFT JOIN sales_reps cr ON cr.id = d.collected_by_rep_id`,
  extraColumns: 'c.name AS customer_name, al.allocated::text AS allocated, cr.name AS collector_name',
  dateExpr: 'COALESCE(d.payment_date, d.created_at::date)',
  branchColumn: 'd.branch_id',
  // Gap #95: a rep also sees what they collected for another rep's customer.
  docRepColumn: 'd.collected_by_rep_id',
  customerRepColumn: 'c.sales_rep_id',
  partyColumn: 'd.customer_id',
  searchColumns: ['d.payment_number', 'd.reference_number', 'd.cheque_number', 'c.name'],
  money: {
    amount: 'd.amount_amount',
    currency: 'd.amount_currency',
    outstanding: "CASE WHEN d.status = 'posted' THEN d.amount_amount - al.allocated ELSE 0 END",
  },
  extraCounts: { unallocated: "d.status = 'posted' AND d.amount_amount > al.allocated" },
};

/**
 * Both kinds of customer credit note in one list (like Odoo / Wafeq / Qoyod): notes issued by a sales return
 * (stored totals, migration 0148; issued with the return, so no status) and financial notes (migration 0142).
 * The tabs count by kind; a note is a rep's when its customer is.
 */
const CREDIT_NOTE_LIST: DocumentListSpec = {
  from: `(SELECT 'return'::text AS kind, n.id, n.credit_note_number AS number, n.created_at::date AS doc_date, n.created_at,
                 n.branch_id, n.customer_id, r.return_number AS source, n.currency, COALESCE(n.grand_total, 0) AS total,
                 NULL::text AS status
          FROM sales_credit_notes n JOIN sales_returns r ON r.id = n.sales_return_id
          UNION ALL
          SELECT 'financial'::text, f.id, f.note_number, f.note_date, f.created_at, f.branch_id, f.customer_id, f.reason,
                 f.currency, f.total_amount::bigint, f.status
          FROM financial_credit_notes f) d
    JOIN customers c ON c.id = d.customer_id`,
  extraColumns: 'c.name AS customer_name',
  dateExpr: 'd.doc_date',
  branchColumn: 'd.branch_id',
  docRepColumn: null,
  customerRepColumn: 'c.sales_rep_id',
  partyColumn: 'd.customer_id',
  searchColumns: ['d.number', 'd.source', 'c.name'],
  statusExpr: 'd.kind',
  money: { amount: 'd.total', currency: 'd.currency' },
};

type PaymentRow = {
  id: string;
  branch_id: string | null;
  payment_number: string;
  status: string;
  payment_date: string | null;
  payment_method: string;
  reference_number: string | null;
  customer_id: string;
  customer_name: string;
  amount_amount: string;
  amount_currency: string;
  allocated: string | null;
  collected_by_rep_id: string | null;
  collector_name: string | null;
  created_at: Date;
};

function toPaymentRow(row: PaymentRow, allocatedToInvoice: bigint | null): PaymentReceivedRegisterRowDto {
  const amount = BigInt(row.amount_amount);
  const allocated = BigInt(String(row.allocated ?? '0').split('.')[0]!);
  return {
    id: row.id,
    branchId: row.branch_id,
    paymentNumber: row.payment_number,
    status: row.status as PaymentReceivedRegisterRowDto['status'],
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method as PaymentReceivedRegisterRowDto['paymentMethod'],
    referenceNumber: row.reference_number,
    customerId: row.customer_id,
    customerName: row.customer_name,
    currency: row.amount_currency,
    amountMinorUnits: amount.toString(),
    allocatedMinorUnits: allocated.toString(),
    unallocatedMinorUnits: (amount - allocated).toString(),
    allocatedToInvoiceMinorUnits: allocatedToInvoice === null ? null : allocatedToInvoice.toString(),
    collectedByRepId: row.collected_by_rep_id ?? null,
    collectedByRepName: row.collector_name ?? null,
    createdAt: row.created_at,
  };
}

/** A LIKE pattern matching `text` anywhere, with LIKE's own wildcards taken literally. */
function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/**
 * Read model for sales screens: invoices with customer and money state (paid, credited, outstanding, overdue) and a
 * customer's account summary — the same sources as the customer statement.
 *
 * The invoice register is one SQL query over stored totals (migration 0148), so filtering, "open only", paging and
 * the totals of the whole result are exact however many invoices there are (gaps #82 / #83). An invoice's open
 * amount: total − posted receipts allocated − posted financial credit notes allocated − its share of its order's
 * return credit notes, which settle the order's posted invoices oldest first (a window over all of them, whatever
 * the filter).
 */
@Injectable()
export class SalesRegisterService {
  constructor(private readonly ledger: CustomerLedgerSource) {}

  /** The filtered invoices with their money state, as a subquery (the columns of RegisterRow). */
  private registerSql(filters: InvoiceRegisterFilters) {
    const scope = filters.scope ?? { branchIds: null, mainBranchId: null };
    const where: RawBuilder<boolean>[] = [branchCondition(scope, 'si.branch_id'), ownRecordsCondition(scope, 'si.sales_rep_id', 'c.sales_rep_id')];
    if (filters.customerId) where.push(sql<boolean>`so.customer_id = ${filters.customerId}::uuid`);
    if (filters.status) where.push(sql<boolean>`si.status = ${filters.status}`);
    if (filters.salesRepId) where.push(sql<boolean>`si.sales_rep_id = ${filters.salesRepId}::uuid`);
    if (filters.withoutRep) where.push(sql<boolean>`si.sales_rep_id IS NULL`);
    if (filters.branchId) where.push(branchCondition({ branchIds: [filters.branchId], mainBranchId: scope.mainBranchId }, 'si.branch_id'));
    if (filters.openOnly) where.push(sql<boolean>`si.status = 'posted'`);
    if (filters.fromDate) where.push(sql<boolean>`COALESCE(si.invoice_date, si.created_at::date) >= ${filters.fromDate}::date`);
    if (filters.toDate) where.push(sql<boolean>`COALESCE(si.invoice_date, si.created_at::date) <= ${filters.toDate}::date`);
    if (filters.salesOrderIds) where.push(sql<boolean>`si.sales_order_id = ANY(${filters.salesOrderIds}::uuid[])`);
    if (filters.invoiceIds) where.push(sql<boolean>`si.id = ANY(${filters.invoiceIds}::uuid[])`);
    if (filters.q) {
      const like = containsPattern(filters.q);
      where.push(sql<boolean>`(si.invoice_number ILIKE ${like} OR c.name ILIKE ${like})`);
    }
    const paid = (invoice: string) => sql`COALESCE((SELECT SUM(pa.allocated_amount_amount) FROM payment_allocations pa
        JOIN payments_received p ON p.id = pa.payment_received_id
        WHERE p.status = 'posted' AND pa.sales_invoice_id = ${sql.raw(invoice)}), 0)`;
    const noteCredit = (invoice: string) => sql`COALESCE((SELECT SUM(a.amount) FROM financial_credit_note_allocations a
        JOIN financial_credit_notes n ON n.id = a.financial_credit_note_id
        WHERE n.status = 'posted' AND a.sales_invoice_id = ${sql.raw(invoice)}), 0)`;
    return sql<RegisterRow>`
      WITH base AS (
        SELECT si.id, si.branch_id, si.invoice_number, si.sales_rep_id, rep.name AS sales_rep_name, si.status,
               si.invoice_date, si.due_date, si.sales_order_id, si.created_at, so.customer_id, c.name AS customer_name,
               c.payment_terms_days, si.total_currency AS currency, COALESCE(si.grand_total, 0) AS total,
               ${paid('si.id')} AS paid,
               CASE WHEN si.status = 'posted' THEN ${noteCredit('si.id')} ELSE 0 END AS note_credit
        FROM sales_invoices si
        JOIN sales_orders so ON so.id = si.sales_order_id
        JOIN customers c ON c.id = so.customer_id
        LEFT JOIN sales_reps rep ON rep.id = si.sales_rep_id
        WHERE ${sql.join(where, sql` AND `)}
      ),
      order_credit AS (
        SELECT d.sales_order_id, SUM(cn.grand_total) AS credit
        FROM sales_credit_notes cn
        JOIN sales_returns r ON r.id = cn.sales_return_id
        JOIN deliveries d ON d.id = r.delivery_id
        WHERE cn.grand_total IS NOT NULL AND d.sales_order_id IN (SELECT sales_order_id FROM base WHERE status = 'posted')
        GROUP BY d.sales_order_id
      ),
      posted AS (
        SELECT si.id, si.sales_order_id, si.created_at,
               GREATEST(COALESCE(si.grand_total, 0) - ${paid('si.id')} - ${noteCredit('si.id')}, 0) AS remaining
        FROM sales_invoices si
        WHERE si.status = 'posted' AND si.sales_order_id IN (SELECT sales_order_id FROM order_credit)
      ),
      spread AS (
        SELECT p.id,
               GREATEST(0, LEAST(p.remaining, oc.credit - COALESCE(SUM(p.remaining) OVER (
                 PARTITION BY p.sales_order_id ORDER BY p.created_at, p.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))) AS return_credit
        FROM posted p JOIN order_credit oc ON oc.sales_order_id = p.sales_order_id
      )
      SELECT b.id, b.branch_id, b.invoice_number, b.sales_rep_id, b.sales_rep_name, b.status, b.invoice_date, b.due_date,
             b.sales_order_id, b.created_at, b.customer_id, b.customer_name, b.payment_terms_days, b.currency,
             b.total::text AS total, b.paid::text AS paid,
             (b.note_credit + COALESCE(s.return_credit, 0))::text AS credited,
             (CASE WHEN b.status = 'posted' THEN GREATEST(b.total - b.paid - b.note_credit - COALESCE(s.return_credit, 0), 0) ELSE 0 END)::text AS outstanding
      FROM base b LEFT JOIN spread s ON s.id = b.id`;
  }

  /** The filtered register, "open only" applied on the computed open amount. */
  private filteredSql(filters: InvoiceRegisterFilters) {
    return sql<RegisterRow>`SELECT * FROM (${this.registerSql(filters)}) r WHERE ${filters.openOnly ? sql`r.outstanding::bigint > 0` : sql`TRUE`}`;
  }

  /** The plain list (pickers, a customer's invoices, installment checks): newest first, at most 2,000. */
  /**
   * What returns' credit notes already took off each invoice (gap #94), in minor units: the register's «credited»
   * without the financial credit notes, which the payment allocations already count as settled (migration 0142). A
   * receipt can then never be allocated past what the customer still owes.
   */
  async returnCreditByInvoice(db: Kysely<TenantDatabase>, invoiceIds: string[]): Promise<Map<string, bigint>> {
    const credited = new Map<string, bigint>();
    if (invoiceIds.length === 0) return credited;
    const rows = await sql<{ id: string; return_credit: string }>`
      SELECT r.id, (r.credited::bigint - COALESCE((SELECT SUM(a.amount) FROM financial_credit_note_allocations a
          JOIN financial_credit_notes n ON n.id = a.financial_credit_note_id
          WHERE n.status = 'posted' AND a.sales_invoice_id = r.id), 0))::bigint::text AS return_credit
      FROM (${this.registerSql({ invoiceIds })}) r`.execute(db);
    for (const row of rows.rows) credited.set(row.id, BigInt(row.return_credit));
    return credited;
  }

  async invoices(db: Kysely<TenantDatabase>, filters: InvoiceRegisterFilters = {}): Promise<SalesInvoiceRegisterRowDto[]> {
    if (filters.salesOrderIds && filters.salesOrderIds.length === 0) return [];
    const rows = await sql<RegisterRow>`
      SELECT * FROM (${this.filteredSql(filters)}) f
      ORDER BY ${sql.raw(ORDER_BY[filters.sort ?? 'newest'])}
      LIMIT ${MAX_ROWS}`.execute(db);
    return this.toRows(db, rows.rows);
  }

  /** One page of the register (gap #83), with the size and money totals of the whole filtered result. */
  async invoicePage(
    db: Kysely<TenantDatabase>,
    filters: InvoiceRegisterFilters,
    page: { limit: number; offset: number },
  ): Promise<SalesInvoiceRegisterPageDto> {
    const filtered = this.filteredSql(filters);
    const unfiltered = this.registerSql({ ...filters, status: undefined, openOnly: false });
    const [rows, totals, counts] = await Promise.all([
      sql<RegisterRow>`
        SELECT * FROM (${filtered}) f
        ORDER BY ${sql.raw(ORDER_BY[filters.sort ?? 'newest'])}
        LIMIT ${page.limit} OFFSET ${page.offset}`.execute(db),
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
      items: await this.toRows(db, rows.rows),
      total: totals.rows.reduce((sum, row) => sum + Number(row.count), 0),
      limit: page.limit,
      offset: page.offset,
      totals: totals.rows
        .filter((row) => row.currency !== null)
        .map((row) => ({ currency: row.currency!, count: Number(row.count), totalMinorUnits: row.total, outstandingMinorUnits: row.outstanding })),
    };
  }

  /** Register rows → DTOs, with due dates from installment schedules (only the rows at hand). */
  private async toRows(db: Kysely<TenantDatabase>, rows: RegisterRow[]): Promise<SalesInvoiceRegisterRowDto[]> {
    if (rows.length === 0) return [];
    const installmentRows = await db
      .selectFrom('sales_invoice_installments')
      .select(['sales_invoice_id', 'due_date', 'amount_amount'])
      .where(sql<boolean>`sales_invoice_id = ANY(${rows.map((r) => r.id)}::uuid[])`)
      .orderBy('sequence')
      .execute();
    const installmentsByInvoice = groupBy(installmentRows, (r) => r.sales_invoice_id);
    const today = localIsoDate();
    return rows.map((row) => {
      const paidMinor = BigInt(row.paid);
      const creditedMinor = BigInt(row.credited);
      const outstanding = BigInt(row.outstanding);
      const date = row.invoice_date ?? localIsoDate(row.created_at);
      const schedule = (installmentsByInvoice.get(row.id) ?? []).map((i) => ({ dueDate: i.due_date, amountMinor: BigInt(i.amount_amount) }));
      const termsDueDate = row.due_date ?? (row.payment_terms_days ? addDays(date, row.payment_terms_days) : row.status === 'posted' ? date : null);
      const dueDate = schedule.length ? (earliestUnpaidDueDate(schedule, paidMinor + creditedMinor) ?? schedule.at(-1)!.dueDate) : termsDueDate;
      const overdueDays = outstanding > 0n && dueDate && dueDate < today ? Math.round((Date.parse(today) - Date.parse(dueDate)) / 86_400_000) : 0;
      return {
        id: row.id,
        branchId: row.branch_id,
        invoiceNumber: row.invoice_number,
        status: row.status as SalesInvoiceRegisterRowDto['status'],
        invoiceDate: row.invoice_date,
        dueDate,
        customerId: row.customer_id,
        customerName: row.customer_name,
        salesRepId: row.sales_rep_id,
        salesRepName: row.sales_rep_name,
        salesOrderId: row.sales_order_id,
        currency: row.currency ?? '',
        totalMinorUnits: row.total,
        paidMinorUnits: row.paid,
        creditedMinorUnits: row.credited,
        outstandingMinorUnits: row.outstanding,
        overdueDays,
        installmentsCount: schedule.length,
        createdAt: row.created_at,
      };
    });
  }

  /** Payments with customer name and allocated / unallocated amounts (optionally only those applied to one invoice). */
  async payments(
    db: Kysely<TenantDatabase>,
    filters: { customerId?: string; salesInvoiceId?: string; status?: string } = {},
  ): Promise<PaymentReceivedRegisterRowDto[]> {
    let query = db
      .selectFrom('payments_received as p')
      .innerJoin('customers as c', 'c.id', 'p.customer_id')
      .leftJoin('sales_reps as cr', 'cr.id', 'p.collected_by_rep_id')
      .select([
        'p.collected_by_rep_id',
        'cr.name as collector_name',
        'p.id',
        'p.branch_id',
        'p.payment_number',
        'p.status',
        'p.payment_date',
        'p.payment_method',
        'p.reference_number',
        'p.customer_id',
        'p.amount_amount',
        'p.amount_currency',
        'p.created_at',
        'c.name as customer_name',
        (eb) =>
          eb
            .selectFrom('payment_allocations as pa')
            .select(sql<string>`COALESCE(SUM(pa.allocated_amount_amount), 0)`.as('a'))
            .whereRef('pa.payment_received_id', '=', 'p.id')
            .as('allocated'),
      ]);
    if (filters.customerId) query = query.where('p.customer_id', '=', filters.customerId);
    if (filters.status) query = query.where('p.status', '=', filters.status);
    const invoiceId = filters.salesInvoiceId;
    if (invoiceId) {
      query = query.where((eb) =>
        eb.exists(
          eb
            .selectFrom('payment_allocations as pi')
            .select('pi.id')
            .whereRef('pi.payment_received_id', '=', 'p.id')
            .where('pi.sales_invoice_id', '=', invoiceId),
        ),
      );
    }
    const rows = await query.orderBy('p.created_at', 'desc').limit(MAX_ROWS).execute();
    const toInvoice = new Map<string, bigint>();
    if (invoiceId && rows.length > 0) {
      const applied = await db
        .selectFrom('payment_allocations')
        .select(['payment_received_id', sql<string>`SUM(allocated_amount_amount)`.as('a')])
        .where('sales_invoice_id', '=', invoiceId)
        .where('payment_received_id', 'in', rows.map((r) => r.id))
        .groupBy('payment_received_id')
        .execute();
      for (const r of applied) toInvoice.set(r.payment_received_id, BigInt(String(r.a).split('.')[0]!));
    }
    return rows.map((row) =>
      toPaymentRow({ ...row, allocated: row.allocated == null ? null : String(row.allocated) }, invoiceId ? (toInvoice.get(row.id) ?? 0n) : null),
    );
  }

  /** One page of the receipts (gap #59): `status` 'unallocated' = posted with money not yet applied to invoices. */
  async paymentPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
    /** Gap #95: only this collector's receipts; 'none' = receipts with no collector. */
    collectorId?: string,
  ): Promise<DocumentPageDto<PaymentReceivedRegisterRowDto>> {
    if (collectorId) {
      filters = {
        ...filters,
        narrow: [
          ...(filters.narrow ?? []),
          collectorId === 'none' ? sql<boolean>`d.collected_by_rep_id IS NULL` : sql<boolean>`d.collected_by_rep_id = ${collectorId}::uuid`,
        ],
      };
    }
    const unallocated = filters.status === 'unallocated';
    const result = await pageDocuments<PaymentRow>(
      db,
      PAYMENT_LIST,
      unallocated ? { ...filters, status: undefined, extra: [sql<boolean>`d.status = 'posted' AND d.amount_amount > al.allocated`] } : filters,
      scope,
      page,
    );
    return toDocumentPageDto(result, result.rows.map((row) => toPaymentRow(row, null)), page);
  }

  /** One page of the credit notes of both kinds (gap #59); `status` is the kind tab ('return' / 'financial'). */
  async creditNotePage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPageDto<SalesCreditNoteRegisterRowDto>> {
    const result = await pageDocuments<{
      kind: 'return' | 'financial';
      id: string;
      number: string;
      doc_date: string;
      branch_id: string | null;
      customer_id: string;
      customer_name: string;
      source: string;
      currency: string;
      total: string;
      status: string | null;
      created_at: Date;
    }>(db, CREDIT_NOTE_LIST, filters, scope, page);
    return toDocumentPageDto(
      result,
      result.rows.map((row) => ({
        kind: row.kind,
        id: row.id,
        number: row.number,
        date: row.doc_date,
        branchId: row.branch_id,
        customerId: row.customer_id,
        customerName: row.customer_name,
        source: row.source,
        currency: row.currency,
        totalMinorUnits: String(row.total),
        status: row.status as SalesCreditNoteRegisterRowDto['status'],
        createdAt: row.created_at,
      })),
      page,
    );
  }

  /** Each customer's balance in its own currency (gap #59: only the given customers' entries are read). */
  async customerBalances(db: Kysely<TenantDatabase>, customers: { id: string; defaultCurrency: string }[]): Promise<Map<string, bigint>> {
    const currencyOf = new Map(customers.map((c) => [c.id, c.defaultCurrency]));
    const balances = new Map<string, bigint>(customers.map((c) => [c.id, 0n]));
    if (customers.length === 0) return balances;
    for (const entry of await this.ledger.listEntries(db, [...currencyOf.keys()])) {
      if (entry.currency !== currencyOf.get(entry.partyId)) continue;
      balances.set(entry.partyId, (balances.get(entry.partyId) ?? 0n) + entry.amountMinor);
    }
    return balances;
  }

  async customerSummary(db: Kysely<TenantDatabase>, customerId: string): Promise<CustomerAccountSummaryDto> {
    const customer = await db.selectFrom('customers').select('default_currency').where('id', '=', customerId).executeTakeFirstOrThrow();
    const entries = await this.ledger.listEntries(db, customerId);
    const balance = entries.reduce((sum, e) => sum + e.amountMinor, 0n);
    const invoices = await this.invoices(db, { customerId, openOnly: true });
    const open = invoices.reduce((sum, r) => sum + BigInt(r.outstandingMinorUnits), 0n);
    const buckets = { current: 0n, '1_30': 0n, '31_60': 0n, '61_90': 0n, '90_plus': 0n };
    for (const row of invoices) {
      const amount = BigInt(row.outstandingMinorUnits);
      const d = row.overdueDays;
      const key = d <= 0 ? 'current' : d <= 30 ? '1_30' : d <= 60 ? '31_60' : d <= 90 ? '61_90' : '90_plus';
      buckets[key] += amount;
    }
    const overdue = open - buckets.current;
    const yearStart = `${localIsoDate().slice(0, 4)}-01-01`;
    const sales = entries.filter((e) => e.kind === 'sales_invoice' && e.date >= yearStart).reduce((sum, e) => sum + e.amountMinor, 0n);
    const lastOf = (kind: string) => entries.filter((e) => e.kind === kind).map((e) => e.date).sort().at(-1) ?? null;
    // Per payment: its amount minus what is allocated.
    const perPayment = await db
      .selectFrom('payments_received as p')
      .select([
        'p.amount_amount',
        (eb) =>
          eb
            .selectFrom('payment_allocations as pa')
            .select(sql<string>`COALESCE(SUM(pa.allocated_amount_amount), 0)`.as('a'))
            .whereRef('pa.payment_received_id', '=', 'p.id')
            .as('allocated'),
      ])
      .where('p.customer_id', '=', customerId)
      .where('p.status', '=', 'posted')
      .execute();
    const paymentsUnallocated = perPayment.reduce((sum, p) => sum + BigInt(p.amount_amount) - BigInt(String(p.allocated ?? '0').split('.')[0]!), 0n);
    // Migration 0142: a posted financial credit note's unallocated remainder is credit to apply too.
    const perNote = await db
      .selectFrom('financial_credit_notes as n')
      .select([
        'n.total_amount',
        (eb) =>
          eb
            .selectFrom('financial_credit_note_allocations as a')
            .select(sql<string>`COALESCE(SUM(a.amount), 0)`.as('a'))
            .whereRef('a.financial_credit_note_id', '=', 'n.id')
            .as('allocated'),
      ])
      .where('n.customer_id', '=', customerId)
      .where('n.status', '=', 'posted')
      .execute();
    const unallocatedMinor =
      paymentsUnallocated +
      perNote.reduce((sum, n) => sum + BigInt(n.total_amount) - BigInt(String(n.allocated ?? '0').split('.')[0]!), 0n);
    return {
      customerId,
      currency: invoices[0]?.currency || customer.default_currency,
      balanceMinorUnits: balance.toString(),
      openInvoicesMinorUnits: open.toString(),
      overdueMinorUnits: overdue.toString(),
      unallocatedPaymentsMinorUnits: unallocatedMinor.toString(),
      aging: (Object.keys(buckets) as Array<keyof typeof buckets>).map((bucket) => ({ bucket, amountMinorUnits: buckets[bucket].toString() })),
      lastInvoiceDate: lastOf('sales_invoice'),
      lastPaymentDate: lastOf('payment_received'),
      salesThisYearMinorUnits: sales.toString(),
    };
  }
}
