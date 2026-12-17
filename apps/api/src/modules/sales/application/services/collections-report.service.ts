import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { CollectionsReportDto, CollectionsReportQueryDto, CollectionsReportRowDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';

/**
 * Collections per rep (gap #95; Daftra's «Payments by Staff»): posted, not-voided receipts dated in the period
 * (COALESCE(payment_date, created_at::date)), one row per collector plus a «no collector» row — count, total, by method
 * (cash / cheque / other) and allocated vs unallocated. Company currency only; other-currency receipts are counted as
 * excluded. Commission on collections still goes to the invoice's rep (the seller), not the collector.
 */
@Injectable()
export class CollectionsReportService {
  constructor(private readonly tenantSettings: TenantSettingsService) {}

  async report(
    db: Kysely<TenantDatabase>,
    query: CollectionsReportQueryDto,
    /** A rep limited to their own records: only their row (null = linked to no rep, so nothing). */
    onlyRepId?: string | null,
  ): Promise<CollectionsReportDto> {
    const currency = (await this.tenantSettings.get(db)).currencyCode;
    const fromDate = query.fromDate ?? null;
    const toDate = query.toDate ?? null;
    const dateExpr = sql`COALESCE(p.payment_date, p.created_at::date)`;
    const where = [
      sql`p.status = 'posted'`,
      sql`p.void_date IS NULL`,
      ...(fromDate ? [sql`${dateExpr} >= ${fromDate}::date`] : []),
      ...(toDate ? [sql`${dateExpr} <= ${toDate}::date`] : []),
      ...(onlyRepId === undefined ? [] : onlyRepId === null ? [sql`FALSE`] : [sql`p.collected_by_rep_id = ${onlyRepId}::uuid`]),
    ];
    const filtered = sql.join(where, sql` AND `);

    const rows = await sql<{
      rep_id: string | null;
      rep_name: string | null;
      receipts: string;
      total: string;
      cash: string;
      cheque: string;
      other: string;
      allocated: string;
    }>`
      SELECT p.collected_by_rep_id AS rep_id, r.name AS rep_name, COUNT(*)::text AS receipts,
             SUM(p.amount_amount)::text AS total,
             SUM(CASE WHEN p.payment_method = 'cash' THEN p.amount_amount ELSE 0 END)::text AS cash,
             SUM(CASE WHEN p.payment_method = 'check' THEN p.amount_amount ELSE 0 END)::text AS cheque,
             SUM(CASE WHEN p.payment_method NOT IN ('cash', 'check') THEN p.amount_amount ELSE 0 END)::text AS other,
             SUM(al.allocated)::text AS allocated
        FROM payments_received p
        LEFT JOIN sales_reps r ON r.id = p.collected_by_rep_id
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(pa.allocated_amount_amount), 0) AS allocated
                             FROM payment_allocations pa WHERE pa.payment_received_id = p.id) al ON TRUE
       WHERE ${filtered} AND p.amount_currency = ${currency}
       GROUP BY p.collected_by_rep_id, r.name
    `.execute(db);
    const excluded = await sql<{ n: string }>`
      SELECT COUNT(*)::text AS n FROM payments_received p WHERE ${filtered} AND p.amount_currency <> ${currency}
    `.execute(db);

    const toRow = (row: (typeof rows.rows)[number]): CollectionsReportRowDto => {
      const total = whole(row.total);
      const allocated = whole(row.allocated);
      return {
        salesRepId: row.rep_id,
        label: row.rep_name ?? '',
        receiptCount: Number(row.receipts),
        totalMinorUnits: total.toString(),
        cashMinorUnits: whole(row.cash).toString(),
        chequeMinorUnits: whole(row.cheque).toString(),
        otherMinorUnits: whole(row.other).toString(),
        allocatedMinorUnits: allocated.toString(),
        unallocatedMinorUnits: (total - allocated).toString(),
      };
    };
    // Biggest collector first; «no collector» last.
    const reportRows = rows.rows
      .map(toRow)
      .sort((a, b) =>
        a.salesRepId === null ? 1 : b.salesRepId === null ? -1 : Number(BigInt(b.totalMinorUnits) - BigInt(a.totalMinorUnits)) || a.label.localeCompare(b.label),
      );
    const sum = (key: keyof Omit<CollectionsReportRowDto, 'salesRepId' | 'label' | 'receiptCount'>) =>
      reportRows.reduce((acc, row) => acc + BigInt(row[key]), 0n).toString();
    return {
      fromDate,
      toDate,
      currency,
      rows: reportRows,
      totals: {
        receiptCount: reportRows.reduce((acc, row) => acc + row.receiptCount, 0),
        totalMinorUnits: sum('totalMinorUnits'),
        cashMinorUnits: sum('cashMinorUnits'),
        chequeMinorUnits: sum('chequeMinorUnits'),
        otherMinorUnits: sum('otherMinorUnits'),
        allocatedMinorUnits: sum('allocatedMinorUnits'),
        unallocatedMinorUnits: sum('unallocatedMinorUnits'),
      },
      excludedForeignCurrencyReceipts: Number(excluded.rows[0]?.n ?? 0),
    };
  }
}

/** A NUMERIC sum as whole minor units. */
function whole(value: string | null): bigint {
  return BigInt(String(value ?? '0').split('.')[0]!);
}
