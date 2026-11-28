import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { ChequeSummaryDto, PageCurrencyTotalsDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { branchCondition, ownRecordsCondition, type ListScope } from './list-scope';

/**
 * One page of a document list in SQL (gaps #59 / #83, phase 3): filters, search, the branch / reps' own-records
 * limits, newest first, with the size of the whole result, a count per status for the list's tabs and, when the
 * document carries an amount, money totals of the whole result per currency. Each list describes its tables and
 * columns once (DocumentListSpec); the repository keeps mapping rows to its domain objects.
 * Table / column names come from the spec (fixed literals in code), never from the request.
 */
export interface DocumentListSpec {
  /** FROM … with any joins; the document table is aliased `d`. */
  from: string;
  /** Extra columns besides d.* (e.g. "c.name AS party_name"). */
  extraColumns?: string;
  /** The document date (for the date filter): e.g. "COALESCE(d.quotation_date, d.created_at::date)". */
  dateExpr: string;
  /** Expression holding the branch (NULL = main branch), or null when the list isn't branch-limited. */
  branchColumn: string | null;
  /** Reps' own records: the document's rep column (or null) and the customer's rep column (or null = not a sales list). */
  docRepColumn?: string | null;
  customerRepColumn?: string | null;
  /** The party column the `partyId` filter matches (customer_id / supplier_id), if any. */
  partyColumn?: string | null;
  /** Columns the free-text search looks in (number, party name…). */
  searchColumns: string[];
  /** Extra fixed filters for this list, e.g. "d.pos_session_id IS NULL". */
  baseWhere?: string;
  /** The status the tabs count and the `status` filter matches; default d.status. */
  statusExpr?: string;
  /** Default "d.created_at DESC, d.id DESC". */
  orderBy?: string;
  /** Money totals of the whole result: amount (minor units), currency, and optionally an open amount. */
  money?: { amount: string; currency: string; outstanding?: string };
  /** Tabs that aren't a status (e.g. "unallocated"): tab → condition, counted like the statuses. */
  extraCounts?: Record<string, string>;
}

export interface DocumentPageFilters {
  status?: string;
  partyId?: string;
  fromDate?: string;
  toDate?: string;
  branchId?: string;
  q?: string;
  /** List-specific conditions (built with sql`` from bound values), applied with the other filters but not to the tab counts' status. */
  extra?: RawBuilder<boolean>[];
  /** List-specific filters that also narrow the tab counts (e.g. a category). */
  narrow?: RawBuilder<boolean>[];
}

export interface DocumentPage<Row> {
  rows: Row[];
  total: number;
  statusCounts: Record<string, number>;
  totals: PageCurrencyTotalsDto[];
}

/** A LIKE pattern matching `text` anywhere, with LIKE's own wildcards taken literally. */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/**
 * The spelling variations Arabic users type interchangeably — أ/إ/آ/ٱ → ا, ة → ه, ى → ي, Arabic-Indic and Persian
 * digits → 0–9, tatweel and diacritics dropped — plus case: the same folding as the web's normalizeForSearch, so a
 * server-side search finds what the old in-browser search found ("اسمنت" finds "أسمنت", "١٢٣" finds "123").
 */
const FOLD_FROM = 'أإآٱةى٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';
const FOLD_TO = 'ااااهي01234567890123456789';
const FOLD_DROP = /[ً-ٰٟـ]/g;

export function foldForSearch(text: string): string {
  let folded = text.toLowerCase().replace(FOLD_DROP, '');
  for (let i = 0; i < FOLD_FROM.length; i += 1) folded = folded.split(FOLD_FROM[i]!).join(FOLD_TO[i]!);
  return folded.replace(/\s+/g, ' ').trim();
}

/** foldForSearch in SQL, for a column or expression. */
export function foldSql(expr: RawBuilder<unknown>): RawBuilder<string> {
  return sql<string>`regexp_replace(translate(lower(${expr}::text), ${FOLD_FROM}, ${FOLD_TO}), '[ً-ٰٟـ]', '', 'g')`;
}

function conditions(spec: DocumentListSpec, filters: DocumentPageFilters, scope: ListScope, withStatus: boolean): RawBuilder<boolean>[] {
  const where: RawBuilder<boolean>[] = [];
  if (spec.baseWhere) where.push(sql<boolean>`${sql.raw(spec.baseWhere)}`);
  if (spec.branchColumn) where.push(branchCondition(scope, spec.branchColumn));
  if (spec.customerRepColumn) where.push(ownRecordsCondition(scope, spec.docRepColumn ?? null, spec.customerRepColumn));
  if (withStatus && filters.status) where.push(sql<boolean>`${sql.raw(spec.statusExpr ?? 'd.status')} = ${filters.status}`);
  if (filters.partyId && spec.partyColumn) where.push(sql<boolean>`${sql.raw(spec.partyColumn)} = ${filters.partyId}::uuid`);
  if (filters.fromDate) where.push(sql<boolean>`${sql.raw(spec.dateExpr)} >= ${filters.fromDate}::date`);
  if (filters.toDate) where.push(sql<boolean>`${sql.raw(spec.dateExpr)} <= ${filters.toDate}::date`);
  if (filters.branchId && spec.branchColumn) {
    where.push(branchCondition({ branchIds: [filters.branchId], mainBranchId: scope.mainBranchId }, spec.branchColumn));
  }
  if (filters.q && spec.searchColumns.length > 0) {
    const like = containsPattern(foldForSearch(filters.q));
    where.push(sql<boolean>`(${sql.join(spec.searchColumns.map((column) => sql`${foldSql(sql.raw(column))} LIKE ${like}`), sql` OR `)})`);
  }
  if (withStatus) where.push(...(filters.extra ?? []));
  where.push(...(filters.narrow ?? []));
  return where.length > 0 ? where : [sql<boolean>`TRUE`];
}

export async function pageDocuments<Row>(
  db: Kysely<TenantDatabase>,
  spec: DocumentListSpec,
  filters: DocumentPageFilters,
  scope: ListScope,
  page: { limit: number; offset: number },
): Promise<DocumentPage<Row>> {
  const select = sql.raw(`d.*${spec.extraColumns ? `, ${spec.extraColumns}` : ''}`);
  const from = sql.raw(spec.from);
  const status = sql.raw(spec.statusExpr ?? 'd.status');
  const filtered = sql.join(conditions(spec, filters, scope, true), sql` AND `);
  const unfiltered = sql.join(conditions(spec, filters, scope, false), sql` AND `);
  const money = spec.money;
  const extraCounts = Object.entries(spec.extraCounts ?? {});
  const [rows, counts, totals, extra] = await Promise.all([
    sql<Row>`
      SELECT ${select} FROM ${from}
      WHERE ${filtered}
      ORDER BY ${sql.raw(spec.orderBy ?? 'd.created_at DESC, d.id DESC')}
      LIMIT ${page.limit} OFFSET ${page.offset}`.execute(db),
    sql<{ status: string | null; n: string }>`
      SELECT ${status} AS status, COUNT(*)::text AS n FROM ${from}
      WHERE ${unfiltered}
      GROUP BY 1`.execute(db),
    money
      ? sql<{ currency: string | null; count: string; total: string; outstanding: string }>`
          SELECT ${sql.raw(money.currency)} AS currency, COUNT(*)::text AS count,
                 COALESCE(SUM(${sql.raw(money.amount)}), 0)::text AS total,
                 COALESCE(SUM(${sql.raw(money.outstanding ?? '0')}), 0)::text AS outstanding
          FROM ${from} WHERE ${filtered} GROUP BY 1 ORDER BY COUNT(*) DESC`.execute(db)
      : sql<{ currency: string | null; count: string; total: string; outstanding: string }>`
          SELECT NULL::text AS currency, COUNT(*)::text AS count, '0' AS total, '0' AS outstanding
          FROM ${from} WHERE ${filtered}`.execute(db),
    extraCounts.length > 0
      ? sql<Record<string, string>>`
          SELECT ${sql.join(extraCounts.map(([key, condition]) => sql`COUNT(*) FILTER (WHERE ${sql.raw(condition)})::text AS ${sql.ref(key)}`))}
          FROM ${from} WHERE ${unfiltered}`.execute(db)
      : Promise.resolve(null),
  ]);
  const statusCounts: Record<string, number> = { all: 0 };
  for (const row of counts.rows) {
    if (row.status !== null) statusCounts[row.status] = Number(row.n);
    statusCounts.all += Number(row.n);
  }
  for (const [key] of extraCounts) statusCounts[key] = Number(extra?.rows[0]?.[key] ?? 0);
  return {
    rows: rows.rows,
    total: totals.rows.reduce((sum, row) => sum + Number(row.count), 0),
    statusCounts,
    totals: totals.rows
      .filter((row) => row.currency !== null)
      .map((row) => ({ currency: row.currency!, count: Number(row.count), totalMinorUnits: row.total, outstandingMinorUnits: row.outstanding })),
  };
}

/**
 * Open cheques per currency for a cheque list's cards (gap #59): count and amount still open, of which due within
 * `soonDays` days and overdue — over everything the user may see (branch / own-records limits), whatever the filters.
 */
export async function chequeSummary(
  db: Kysely<TenantDatabase>,
  spec: DocumentListSpec,
  openCondition: string,
  scope: ListScope,
  today: string,
  soonDays = 7,
): Promise<ChequeSummaryDto[]> {
  const rows = await sql<{ currency: string; open_count: string; open_amount: string; due_soon: string; overdue: string }>`
    SELECT ${sql.raw(spec.money!.currency)} AS currency, COUNT(*)::text AS open_count,
           COALESCE(SUM(${sql.raw(spec.money!.amount)}), 0)::text AS open_amount,
           COALESCE(SUM(${sql.raw(spec.money!.amount)}) FILTER (
             WHERE ${sql.raw(spec.dateExpr)} >= ${today}::date AND ${sql.raw(spec.dateExpr)} <= ${today}::date + ${soonDays}::int), 0)::text AS due_soon,
           COALESCE(SUM(${sql.raw(spec.money!.amount)}) FILTER (WHERE ${sql.raw(spec.dateExpr)} < ${today}::date), 0)::text AS overdue
    FROM ${sql.raw(spec.from)}
    WHERE ${sql.join(conditions(spec, {}, scope, false), sql` AND `)} AND ${sql.raw(openCondition)}
    GROUP BY 1 ORDER BY COUNT(*) DESC`.execute(db);
  return rows.rows.map((row) => ({
    currency: row.currency,
    openCount: Number(row.open_count),
    openMinorUnits: row.open_amount,
    dueSoonMinorUnits: row.due_soon,
    overdueMinorUnits: row.overdue,
  }));
}

/** The page answer every paged document endpoint returns. */
export function toDocumentPageDto<Row, Item>(
  page: DocumentPage<Row>,
  items: Item[],
  paging: { limit: number; offset: number },
): { items: Item[]; total: number; limit: number; offset: number; totals: PageCurrencyTotalsDto[]; statusCounts: Record<string, number> } {
  return { items, total: page.total, limit: paging.limit, offset: paging.offset, totals: page.totals, statusCounts: page.statusCounts };
}

/** The page a list endpoint was asked for, or null for the plain (unpaged) list that pickers use. */
export function requestedPage(query: { limit?: number; offset?: number }, defaultSize: number): { limit: number; offset: number } | null {
  if (query.limit === undefined && query.offset === undefined) return null;
  return { limit: query.limit ?? defaultSize, offset: query.offset ?? 0 };
}

/** The document-list filters from a documentPageQuerySchema query. */
export function documentFiltersOf(query: {
  status?: string;
  customerId?: string;
  supplierId?: string;
  fromDate?: string;
  toDate?: string;
  branchId?: string;
  q?: string;
}): DocumentPageFilters {
  return {
    status: query.status,
    partyId: query.customerId ?? query.supplierId,
    fromDate: query.fromDate,
    toDate: query.toDate,
    branchId: query.branchId,
    q: query.q,
  };
}
