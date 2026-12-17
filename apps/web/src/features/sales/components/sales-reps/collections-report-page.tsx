import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { CollectionsReportRowDto } from '@erp-platform/contracts';
import { PageHeader, Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@erp-platform/ui';

import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { PeriodPicker, ReportFrame, ReportSection, periodText, useReportParams } from '../../../../components/report/report-layout';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { downloadXlsx } from '../../../../lib/xlsx';
import { useCollectionsReport } from '../../api/sales-reps/queries';
import { PAYMENTS_RECEIVED_PATH } from '../payments-received/payment-received-status';

/**
 * تحصيلات المناديب (gap #95; Daftra's «Payments by Staff»): posted receipts in the period by who collected them —
 * count, total, cash / cheques / other, allocated vs unallocated. A row opens the receipts list filtered by that collector.
 */
export function CollectionsReportPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useReportParams();
  const { data: report, isLoading } = useCollectionsReport({ fromDate: params.from, toDate: params.to });

  const labelOf = (row: CollectionsReportRowDto) => (row.salesRepId === null ? t('sales.paymentsReceived.noCollector') : row.label);
  const money = (v: string) => Number(minorUnitsToDecimalString(v));
  const amountKeys = ['totalMinorUnits', 'cashMinorUnits', 'chequeMinorUnits', 'otherMinorUnits', 'allocatedMinorUnits', 'unallocatedMinorUnits'] as const;
  const amountHeaders = ['total', 'cash', 'cheque', 'other', 'allocated', 'unallocated'] as const;

  function openReceipts(row: CollectionsReportRowDto) {
    const query = new URLSearchParams({ collector: row.salesRepId ?? 'none', status: 'posted' });
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    navigate(`${PAYMENTS_RECEIVED_PATH}?${query.toString()}`);
  }

  function exportXlsx() {
    if (!report) return;
    downloadXlsx(
      `${t('collectionsReport.title')} ${report.fromDate ?? ''} ${report.toDate ?? ''}`.trim(),
      [t('collectionsReport.collector'), t('collectionsReport.count'), ...amountHeaders.map((key) => t(`collectionsReport.${key}`))],
      report.rows.map((row) => [labelOf(row), row.receiptCount, ...amountKeys.map((key) => money(row[key]))]),
    );
  }

  return (
    <div className="grid gap-5">
      <PageHeader title={t('collectionsReport.title')} description={t('collectionsReport.subtitle')} />
      <ReportFrame
        title={t('collectionsReport.title')}
        period={periodText(t, params.from, params.to)}
        loading={isLoading}
        onExport={report ? exportXlsx : undefined}
        filters={<PeriodPicker from={params.from} to={params.to} onChange={(range) => params.set(range)} />}
      >
        {report ? (
          <div className="grid gap-2">
            {report.excludedForeignCurrencyReceipts > 0 ? (
              <p className="text-xs text-muted-foreground print:hidden">
                {t('collectionsReport.foreignExcluded', { count: report.excludedForeignCurrencyReceipts, currency: report.currency })}
              </p>
            ) : null}
            <ReportSection>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('collectionsReport.collector')}</TableHead>
                    <TableHead className={AMOUNT_CELL}>{t('collectionsReport.count')}</TableHead>
                    {amountHeaders.map((key) => (
                      <TableHead key={key} className={AMOUNT_CELL}>
                        {t(`collectionsReport.${key}`)}
                        {key === 'total' ? <span className="text-xs font-normal"> ({report.currency})</span> : null}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.rows.map((row) => (
                    <TableRow key={row.salesRepId ?? 'none'} className="cursor-pointer" onClick={() => openReceipts(row)}>
                      <TableCell>
                        <span className={row.salesRepId === null ? 'text-muted-foreground' : 'font-medium'}>{labelOf(row)}</span>
                      </TableCell>
                      <TableCell className={AMOUNT_CELL}>{row.receiptCount}</TableCell>
                      {amountKeys.map((key) => (
                        <TableCell key={key} className={key === 'totalMinorUnits' ? `${AMOUNT_CELL} font-medium` : AMOUNT_CELL}>
                          <Amount value={row[key]} hideCurrency zeroAsDash />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                  {report.rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                        {t('collectionsReport.empty')}
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
                {report.rows.length > 0 ? (
                  <TableFooter>
                    <TableRow className="font-semibold">
                      <TableCell>{t('collectionsReport.totalRow')}</TableCell>
                      <TableCell className={AMOUNT_CELL}>{report.totals.receiptCount}</TableCell>
                      {amountKeys.map((key) => (
                        <TableCell key={key} className={AMOUNT_CELL}>
                          <Amount value={report.totals[key]} hideCurrency />
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableFooter>
                ) : null}
              </Table>
            </ReportSection>
            <p className="text-xs text-muted-foreground">{t('collectionsReport.note')}</p>
          </div>
        ) : null}
      </ReportFrame>
    </div>
  );
}
