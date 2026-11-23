import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { GeneralLedgerLineDto } from '@erp-platform/contracts';
import { EmptyState, Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@erp-platform/ui';
import { BookOpen } from 'lucide-react';

import { useGeneralLedgerReport } from '../../api/accounting-reports/queries';
import { useChartOfAccounts } from '../../api/chart-of-accounts/queries';
import { AccountPicker } from '../account-picker';
import { sourceRefKey, sourceRouteKey } from '../journal-entries/journal-entry-status';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { PeriodPicker, ReportFrame, ReportSection, periodText, useReportParams } from '../../../../components/report/report-layout';
import { ENTITY_ROUTES } from '../../../../lib/entity-routes';
import { formatDate } from '../../../../lib/format-date';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { downloadXlsx } from '../../../../lib/xlsx';
import { DimensionFilters } from './dimension-filters';

/** The page of the document behind an automatic entry ('inventory_goods_receipt' → the receipt). */
function sourceRoute(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  const key = sourceRouteKey(type);
  const route = ENTITY_ROUTES[key] ?? ENTITY_ROUTES[key.replace(/^inventory_/, '')];
  return route ? route(id) : null;
}

/**
 * دفتر الأستاذ — one account's entries in a period, opening and running balance. A group account
 * combines every account under it (with an account column). Optional branch / cost-center filters.
 * The entry number opens the entry; the source label opens the document behind it.
 */
export function GeneralLedgerReport() {
  const { t } = useTranslation();
  const params = useReportParams({ preset: 'thisYear' });
  const accountId = params.get('account') ?? undefined;
  const branchId = params.get('branch');
  const costCenterId = params.get('costCenter');
  const { data: accounts } = useChartOfAccounts();
  // Group accounts too: their ledger is every account under them combined.
  const pickable = useMemo(() => (accounts ?? []).filter((a) => a.isActive), [accounts]);
  const { data: report, isLoading } = useGeneralLedgerReport({
    accountId,
    fromDate: params.from,
    toDate: params.to,
    branchId,
    costCenterId,
  });
  const showAccount = Boolean(report?.isGroup);
  const columnCount = showAccount ? 8 : 7;

  const sourceLabel = (line: GeneralLedgerLineDto) =>
    line.sourceReferenceType
      ? t(`accounting.journalEntries.sourceRef.${sourceRefKey(line.sourceReferenceType)}`, {
          defaultValue: t('accounting.journalEntries.sourceValue.auto'),
        })
      : t('accounting.journalEntries.sourceValue.manual');

  function exportXlsx() {
    if (!report) return;
    const n = (minor: string) => Number(minorUnitsToDecimalString(minor));
    downloadXlsx(
      `${t('accounting.reports.generalLedger')} ${report.accountCode} ${params.from} ${params.to}`,
      [
        t('accounting.journalEntries.entryDate'),
        t('accounting.journalEntries.entryNumber'),
        ...(showAccount ? [t('accounting.reports.account')] : []),
        t('accounting.journalEntries.description'),
        t('accounting.journalEntries.source'),
        t('accounting.journalEntries.debit'),
        t('accounting.journalEntries.credit'),
        t('accounting.reports.runningBalance'),
      ],
      [
        ['', '', ...(showAccount ? [''] : []), t('accounting.reports.openingBalance'), '', null, null, n(report.openingBalance.amountMinorUnits)],
        ...report.lines.map((line) => [
          line.entryDate,
          line.entryNumber,
          ...(showAccount ? [`${line.accountCode} ${line.accountName}`] : []),
          line.description ?? '',
          sourceLabel(line),
          n(line.debitAmount.amountMinorUnits),
          n(line.creditAmount.amountMinorUnits),
          n(line.runningBalance.amountMinorUnits),
        ]),
      ],
    );
  }

  return (
    <ReportFrame
      title={report ? `${t('accounting.reports.generalLedger')} — ${report.accountCode} ${report.accountName}` : t('accounting.reports.generalLedger')}
      period={periodText(t, params.from, params.to)}
      loading={Boolean(accountId) && isLoading}
      onExport={report ? exportXlsx : undefined}
      filters={
        <>
          <label className="grid gap-1">
            <span className="text-xs font-medium text-muted-foreground">{t('accounting.reports.account')}</span>
            <AccountPicker
              className="h-9 w-72"
              value={accountId}
              accounts={pickable}
              onChange={(account) => params.set({ account })}
            />
          </label>
          <PeriodPicker from={params.from} to={params.to} onChange={(range) => params.set(range)} />
          <DimensionFilters branchId={branchId} costCenterId={costCenterId} onChange={(patch) => params.set(patch)} />
        </>
      }
    >
      {!accountId ? (
        <EmptyState icon={<BookOpen />} title={t('accounting.reports.pickAccount')} description={t('accounting.reports.pickAccountHint')} />
      ) : report ? (
        <ReportSection>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-28">{t('accounting.journalEntries.entryDate')}</TableHead>
                <TableHead className="w-32">{t('accounting.journalEntries.entryNumber')}</TableHead>
                {showAccount ? <TableHead className="w-48">{t('accounting.reports.account')}</TableHead> : null}
                <TableHead>{t('accounting.journalEntries.description')}</TableHead>
                <TableHead className="w-40">{t('accounting.journalEntries.source')}</TableHead>
                <TableHead className={AMOUNT_CELL}>{t('accounting.journalEntries.debit')}</TableHead>
                <TableHead className={AMOUNT_CELL}>{t('accounting.journalEntries.credit')}</TableHead>
                <TableHead className={AMOUNT_CELL}>{t('accounting.reports.runningBalance')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow className="bg-muted/30">
                <TableCell colSpan={columnCount - 1} className="font-medium">
                  {t('accounting.reports.openingBalance')}
                </TableCell>
                <TableCell className={`${AMOUNT_CELL} font-medium`}>
                  <Amount value={report.openingBalance.amountMinorUnits} hideCurrency />
                </TableCell>
              </TableRow>
              {report.lines.map((line, index) => {
                const docRoute = sourceRoute(line.sourceReferenceType, line.sourceReferenceId);
                return (
                  <TableRow key={`${line.journalEntryId}-${index}`}>
                    <TableCell className="tabular-nums">{formatDate(line.entryDate)}</TableCell>
                    <TableCell>
                      <Link
                        to={`/accounting/journal-entries/${line.journalEntryId}`}
                        className="font-medium text-primary hover:underline print:text-foreground"
                      >
                        {line.entryNumber}
                      </Link>
                    </TableCell>
                    {showAccount ? (
                      <TableCell className="max-w-[12rem] truncate">
                        <span className="tabular-nums text-muted-foreground">{line.accountCode}</span> {line.accountName}
                      </TableCell>
                    ) : null}
                    <TableCell className="max-w-[28rem] truncate">{line.description ?? '—'}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {docRoute ? (
                        <Link to={docRoute} className="hover:underline print:no-underline">
                          {sourceLabel(line)}
                        </Link>
                      ) : (
                        sourceLabel(line)
                      )}
                    </TableCell>
                    <TableCell className={AMOUNT_CELL}>
                      <Amount value={line.debitAmount.amountMinorUnits} hideCurrency zeroAsDash />
                    </TableCell>
                    <TableCell className={AMOUNT_CELL}>
                      <Amount value={line.creditAmount.amountMinorUnits} hideCurrency zeroAsDash />
                    </TableCell>
                    <TableCell className={AMOUNT_CELL}>
                      <Amount value={line.runningBalance.amountMinorUnits} hideCurrency />
                    </TableCell>
                  </TableRow>
                );
              })}
              {report.lines.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columnCount} className="py-8 text-center text-muted-foreground">
                    {t('accounting.reports.noActivity')}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
            <TableFooter>
              <TableRow className="font-semibold">
                <TableCell colSpan={columnCount - 1}>{t('accounting.reports.closingBalance')}</TableCell>
                <TableCell className={AMOUNT_CELL}>
                  <Amount value={report.closingBalance.amountMinorUnits} currency={report.closingBalance.currency} />
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </ReportSection>
      ) : null}
    </ReportFrame>
  );
}
