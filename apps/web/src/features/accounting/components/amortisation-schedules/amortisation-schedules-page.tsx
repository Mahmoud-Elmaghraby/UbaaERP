import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { AmortisationRunResultDto, AmortisationScheduleDto } from '@erp-platform/contracts';
import { Badge, Button, Can, DataTable, EmptyState, PageHeader, toast } from '@erp-platform/ui';
import { CalendarClock, Play, Plus } from 'lucide-react';

import { useAmortisationSchedules, usePostDueAmortisation } from '../../api/amortisation-schedules/queries';
import { ApiError } from '../../../../lib/api-client';
import { formatAmount } from '../../../../lib/money';
import { formatDate } from '../../../../lib/format-date';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { useBaseCurrency } from '../../../settings/queries';
import { AMORTISATION_STATUS_VARIANT } from './amortisation-status';

/** Shared by the list and the detail page's "post due now". */
export function useReportAmortisationRun() {
  const { t } = useTranslation();
  const currency = useBaseCurrency();
  return (result: AmortisationRunResultDto) => {
    if (result.posted > 0) {
      toast.success(t('accounting.amortisation.runDone', { count: result.posted, amount: formatAmount(result.totalMinorUnits), currency }));
    } else if (result.failed.length === 0) {
      toast.success(t('accounting.amortisation.runNothing'));
    }
    for (const failure of result.failed) {
      toast.error(t('accounting.amortisation.runFailed', { name: failure.scheduleName, month: failure.periodEnd.slice(0, 7), error: failure.error }));
    }
  };
}

/** مصروفات مقدمة وإيرادات مؤجلة — schedules that release a balance to P&L month by month. */
export function AmortisationSchedulesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data, isLoading } = useAmortisationSchedules();
  const run = usePostDueAmortisation();
  const report = useReportAmortisationRun();
  const schedules = data ?? [];

  const columns = useMemo<ColumnDef<AmortisationScheduleDto>[]>(
    () => [
      { accessorKey: 'name', header: t('accounting.amortisation.name'), cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
      {
        accessorKey: 'kind',
        header: t('accounting.amortisation.kind'),
        cell: ({ row }) => t(`accounting.amortisation.kinds.${row.original.kind}`),
      },
      {
        accessorKey: 'startMonth',
        header: t('accounting.amortisation.period'),
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.startMonth.slice(0, 7)} · {t('accounting.amortisation.monthsCount', { count: row.original.months })}
          </span>
        ),
      },
      {
        accessorKey: 'totalMinorUnits',
        header: () => <div className="text-end">{t('accounting.amortisation.total')}</div>,
        cell: ({ row }) => <div className={AMOUNT_CELL}><Amount value={row.original.totalMinorUnits} hideCurrency /></div>,
      },
      {
        accessorKey: 'releasedMinorUnits',
        header: () => <div className="text-end">{t('accounting.amortisation.released')}</div>,
        cell: ({ row }) => <div className={AMOUNT_CELL}><Amount value={row.original.releasedMinorUnits} hideCurrency /></div>,
      },
      {
        accessorKey: 'remainingMinorUnits',
        header: () => <div className="text-end">{t('accounting.amortisation.remaining')}</div>,
        cell: ({ row }) => <div className={AMOUNT_CELL}><Amount value={row.original.remainingMinorUnits} hideCurrency className="font-medium" /></div>,
      },
      {
        accessorKey: 'nextPeriodEnd',
        header: t('accounting.amortisation.nextRelease'),
        cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{row.original.nextPeriodEnd ? formatDate(row.original.nextPeriodEnd) : '—'}</span>,
      },
      {
        accessorKey: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={AMORTISATION_STATUS_VARIANT[row.original.status]} dot>
            {t(`accounting.amortisation.statuses.${row.original.status}`)}
          </Badge>
        ),
      },
    ],
    [t],
  );

  async function postDue() {
    try {
      report(await run.mutateAsync(undefined));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  return (
    <div className="grid gap-5">
      <PageHeader
        title={t('accounting.tabs.amortisation')}
        description={t('accounting.amortisation.subtitle')}
        actions={
          <Can permission="accounting.manage">
            <Button variant="outline" onClick={postDue} disabled={run.isPending} title={t('accounting.amortisation.postDueHint')}>
              <Play className="me-1 h-4 w-4" />
              {t('accounting.amortisation.postDue')}
            </Button>
            <Button asChild>
              <Link to="/accounting/amortisation/new">
                <Plus className="me-1 h-4 w-4" />
                {t('accounting.amortisation.new')}
              </Link>
            </Button>
          </Can>
        }
      />

      {!isLoading && schedules.length === 0 ? (
        <EmptyState icon={<CalendarClock />} title={t('accounting.amortisation.emptyTitle')} description={t('accounting.amortisation.emptyHint')} />
      ) : (
        <DataTable
          columns={columns}
          data={schedules}
          isLoading={isLoading}
          searchable
          onRowClick={(row) => navigate(`/accounting/amortisation/${row.id}`)}
        />
      )}
    </div>
  );
}
