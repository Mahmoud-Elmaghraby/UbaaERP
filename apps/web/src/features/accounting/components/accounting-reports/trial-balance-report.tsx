import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TrialBalanceRowDto } from '@erp-platform/contracts';
import {
  Badge,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@erp-platform/ui';

import { useTrialBalanceReport } from '../../api/accounting-reports/queries';
import { useChartOfAccounts } from '../../api/chart-of-accounts/queries';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { PeriodPicker, ReportFrame, ReportSection, periodText, useReportParams } from '../../../../components/report/report-layout';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { downloadXlsx } from '../../../../lib/xlsx';
import { DimensionFilters } from './dimension-filters';

const LEAVES = 'leaves';
const MONEY_COLUMNS = ['openingDebit', 'openingCredit', 'periodDebit', 'periodCredit', 'closingDebit', 'closingCredit'] as const;

/** Depth of the deepest account in the chart (1 = roots only). */
function maxDepth(accounts: { id: string; parentId: string | null }[]): number {
  const parentOf = new Map(accounts.map((a) => [a.id, a.parentId]));
  let max = 1;
  for (const account of accounts) {
    let depth = 1;
    let parent = account.parentId;
    while (parent && depth < 20) {
      depth += 1;
      parent = parentOf.get(parent) ?? null;
    }
    max = Math.max(max, depth);
  }
  return max;
}

/**
 * ميزان المراجعة بالأرصدة والمجاميع — opening balance, the period's movement and the closing
 * balance per account, optionally rolled up to a level of the chart (group rows then carry their
 * subtree). Branch / cost-center filters narrow every column. A row opens its ledger.
 */
export function TrialBalanceReport() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useReportParams({ preset: 'thisYear' });
  const branchId = params.get('branch');
  const costCenterId = params.get('costCenter');
  const levelParam = params.get('level');
  const level = levelParam && /^\d+$/.test(levelParam) ? Number(levelParam) : null;
  const { data: accounts } = useChartOfAccounts();
  const depth = useMemo(() => maxDepth(accounts ?? []), [accounts]);
  const { data: report, isLoading } = useTrialBalanceReport(params.to, {
    fromDate: params.from,
    level,
    branchId,
    costCenterId,
  });

  const headers = [
    t('accounting.reports.trialBalanceColumns.openingDebit'),
    t('accounting.reports.trialBalanceColumns.openingCredit'),
    t('accounting.reports.trialBalanceColumns.periodDebit'),
    t('accounting.reports.trialBalanceColumns.periodCredit'),
    t('accounting.reports.trialBalanceColumns.closingDebit'),
    t('accounting.reports.trialBalanceColumns.closingCredit'),
  ];

  function exportXlsx() {
    if (!report) return;
    const n = (minor: string) => Number(minorUnitsToDecimalString(minor));
    downloadXlsx(
      `${t('accounting.reports.trialBalance')} ${params.from} ${params.to}`,
      [t('accounting.chartOfAccounts.code'), t('accounting.chartOfAccounts.name'), ...headers],
      [
        ...report.rows.map((row) => [
          row.accountCode,
          row.accountName,
          ...MONEY_COLUMNS.map((column) => n(row[column].amountMinorUnits)),
        ]),
        ['', t('accounting.reports.total'), ...MONEY_COLUMNS.map((column) => n(report.totals[column].amountMinorUnits))],
      ],
    );
  }

  const openLedger = (row: TrialBalanceRowDto) => {
    const qs = new URLSearchParams({ account: row.accountId, from: params.from, to: params.to });
    if (branchId) qs.set('branch', branchId);
    if (costCenterId) qs.set('costCenter', costCenterId);
    navigate(`/accounting/reports/general-ledger?${qs.toString()}`);
  };

  return (
    <ReportFrame
      title={t('accounting.reports.trialBalance')}
      period={periodText(t, params.from, params.to)}
      loading={isLoading}
      onExport={report ? exportXlsx : undefined}
      filters={
        <>
          <PeriodPicker from={params.from} to={params.to} onChange={(range) => params.set(range)} />
          <label className="grid gap-1">
            <span className="text-xs font-medium text-muted-foreground">{t('accounting.reports.accountLevel')}</span>
            <Select value={level ? String(level) : LEAVES} onValueChange={(v) => params.set({ level: v === LEAVES ? null : v })}>
              <SelectTrigger className="h-9 w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={LEAVES}>{t('accounting.reports.leafAccounts')}</SelectItem>
                {Array.from({ length: depth }, (_, i) => i + 1).map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {t('accounting.reports.levelN', { level: n })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <DimensionFilters branchId={branchId} costCenterId={costCenterId} onChange={(patch) => params.set(patch)} />
          {report ? (
            <Badge variant={report.isBalanced ? 'success' : 'danger'} className="mb-1.5">
              {report.isBalanced ? t('accounting.reports.balanced') : t('accounting.reports.unbalanced')}
            </Badge>
          ) : null}
        </>
      }
    >
      {report ? (
        <ReportSection>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead rowSpan={2} className="w-24 align-bottom">
                  {t('accounting.chartOfAccounts.code')}
                </TableHead>
                <TableHead rowSpan={2} className="align-bottom">
                  {t('accounting.chartOfAccounts.name')}
                </TableHead>
                <TableHead colSpan={2} className="border-s text-center">
                  {t('accounting.reports.trialBalanceColumns.opening')}
                </TableHead>
                <TableHead colSpan={2} className="border-s text-center">
                  {t('accounting.reports.trialBalanceColumns.period')}
                </TableHead>
                <TableHead colSpan={2} className="border-s text-center">
                  {t('accounting.reports.trialBalanceColumns.closing')}{' '}
                  <span className="text-xs font-normal">({report.currency})</span>
                </TableHead>
              </TableRow>
              <TableRow>
                {MONEY_COLUMNS.map((column, i) => (
                  <TableHead key={column} className={`${AMOUNT_CELL} ${i % 2 === 0 ? 'border-s' : ''}`}>
                    {t(column.endsWith('Debit') ? 'accounting.journalEntries.debit' : 'accounting.journalEntries.credit')}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow
                  key={row.accountId}
                  className="cursor-pointer print:cursor-auto"
                  onClick={() => openLedger(row)}
                  title={t('accounting.reports.openLedger')}
                >
                  <TableCell className="tabular-nums text-muted-foreground">{row.accountCode}</TableCell>
                  <TableCell className={row.isGroup ? 'font-medium' : undefined}>{row.accountName}</TableCell>
                  {MONEY_COLUMNS.map((column, i) => (
                    <TableCell
                      key={column}
                      className={`${AMOUNT_CELL} ${i % 2 === 0 ? 'border-s' : ''} ${column.startsWith('closing') ? 'font-medium' : ''}`}
                    >
                      <Amount value={row[column].amountMinorUnits} hideCurrency zeroAsDash />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
              {report.rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                    {t('accounting.reports.noActivity')}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
            <TableFooter>
              <TableRow className="font-semibold">
                <TableCell colSpan={2}>{t('accounting.reports.total')}</TableCell>
                {MONEY_COLUMNS.map((column, i) => (
                  <TableCell key={column} className={`${AMOUNT_CELL} ${i % 2 === 0 ? 'border-s' : ''}`}>
                    <Amount value={report.totals[column].amountMinorUnits} hideCurrency />
                  </TableCell>
                ))}
              </TableRow>
            </TableFooter>
          </Table>
        </ReportSection>
      ) : null}
    </ReportFrame>
  );
}
