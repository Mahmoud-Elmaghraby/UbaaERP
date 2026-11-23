import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { FinancialCreditNoteRowDto, FinancialCreditNoteStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can, DataTable, EmptyState, PageHeader } from '@erp-platform/ui';
import { BadgePercent, Plus } from 'lucide-react';

import { useFinancialCreditNotes } from '../../api/financial-credit-notes/queries';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { StatusTabs } from '../../../../components/list/status-tabs';
import { useBranchColumn } from '../../../../components/list/branch-column';
import { formatDate } from '../../../../lib/format-date';
import { SALES } from '../../../../lib/permissions';
import { FINANCIAL_CREDIT_NOTE_STATUS_VARIANT, FINANCIAL_CREDIT_NOTES_PATH } from './financial-credit-note-status';

type StatusTab = 'all' | FinancialCreditNoteStatusDto;
const STATUS_TABS: readonly StatusTab[] = ['all', 'draft', 'posted', 'voided', 'cancelled'];

/** الإشعارات الدائنة المالية (migration 0142) — status tabs, search; a row opens the note. */
export function FinancialCreditNotesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const raw = params.get('status') as StatusTab | null;
  const status: StatusTab = raw && STATUS_TABS.includes(raw) ? raw : 'all';
  const { data: notes, isLoading } = useFinancialCreditNotes();

  const counts = useMemo(() => {
    const result: Record<StatusTab, number> = { all: 0, draft: 0, posted: 0, voided: 0, cancelled: 0 };
    for (const note of notes ?? []) {
      result.all += 1;
      result[note.status] += 1;
    }
    return result;
  }, [notes]);
  const rows = useMemo(() => (notes ?? []).filter((n) => status === 'all' || n.status === status), [notes, status]);

  const branch = useBranchColumn<FinancialCreditNoteRowDto>();
  const columns = useMemo<ColumnDef<FinancialCreditNoteRowDto>[]>(
    () => [
      {
        accessorKey: 'noteNumber',
        header: t('sales.financialCreditNotes.number'),
        cell: ({ row }) => <span className="font-semibold tabular-nums">{row.original.noteNumber}</span>,
      },
      {
        accessorKey: 'noteDate',
        header: t('sales.financialCreditNotes.date'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.noteDate)}</span>,
      },
      {
        accessorKey: 'customerName',
        header: t('sales.financialCreditNotes.customer'),
        cell: ({ row }) => <span className="font-medium">{row.original.customerName}</span>,
      },
      {
        id: 'reason',
        header: t('sales.financialCreditNotes.reason'),
        accessorFn: (row) => t(`sales.financialCreditNotes.reasons.${row.reason}`),
      },
      {
        id: 'total',
        header: () => <div className={AMOUNT_CELL}>{t('sales.financialCreditNotes.total')}</div>,
        accessorFn: (row) => Number(row.totalAmount.amountMinorUnits),
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalAmount.amountMinorUnits} currency={row.original.currency} />
          </div>
        ),
      },
      {
        id: 'unallocated',
        header: () => <div className={AMOUNT_CELL}>{t('sales.financialCreditNotes.unallocated')}</div>,
        accessorFn: (row) => Number(row.unallocatedAmount.amountMinorUnits),
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.unallocatedAmount.amountMinorUnits} currency={row.original.currency} zeroAsDash />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        accessorFn: (row) => t(`sales.financialCreditNotes.status.${row.status}`),
        cell: ({ row }) => (
          <Badge variant={FINANCIAL_CREDIT_NOTE_STATUS_VARIANT[row.original.status]} dot>
            {t(`sales.financialCreditNotes.status.${row.original.status}`)}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${FINANCIAL_CREDIT_NOTES_PATH}/new`}>
          <Plus />
          {t('sales.financialCreditNotes.new')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t('sales.tabs.financialCreditNotes')}
        description={t('sales.financialCreditNotes.subtitle')}
        actions={newButton}
      />
      <DataTable
        columns={[...columns.slice(0, 2), ...branch.columns, ...columns.slice(2)]}
        data={branch.filter(rows)}
        isLoading={isLoading}
        searchable
        searchPlaceholder={t('sales.financialCreditNotes.search')}
        onRowClick={(note) => navigate(`${FINANCIAL_CREDIT_NOTES_PATH}/${note.id}`)}
        emptyState={
          status === 'all' ? (
            <EmptyState icon={<BadgePercent />} title={t('sales.financialCreditNotes.emptyTitle')} action={newButton} />
          ) : undefined
        }
        toolbar={
          <>
            {branch.control}
            <StatusTabs
              tabs={STATUS_TABS}
              value={status}
              onChange={(tab) => setParams(tab === 'all' ? {} : { status: tab }, { replace: true })}
              label={(tab) => (tab === 'all' ? t('documents.all') : t(`sales.financialCreditNotes.status.${tab}`))}
              counts={counts}
            />
          </>
        }
      />
    </div>
  );
}
