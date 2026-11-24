import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { FinancialDebitNoteStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can, DataTable, PageHeader } from '@erp-platform/ui';
import { Plus } from 'lucide-react';

import { useSuppliers } from '../../api/suppliers/queries';
import { usePurchaseDebitNotes } from '../../api/purchase-debit-notes/queries';
import { useFinancialDebitNotes } from '../../api/financial-debit-notes/queries';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { StatusTabs } from '../../../../components/list/status-tabs';
import { formatDate } from '../../../../lib/format-date';
import { PURCH } from '../../../../lib/permissions';
import {
  FINANCIAL_DEBIT_NOTE_STATUS_VARIANT,
  FINANCIAL_DEBIT_NOTES_PATH,
} from '../financial-debit-notes/financial-debit-note-status';

export const DEBIT_NOTES_PATH = '/purchases/debit-notes';

type Kind = 'return' | 'financial';
type TypeTab = 'all' | Kind;
const TYPE_TABS: readonly TypeTab[] = ['all', 'return', 'financial'];

interface Row {
  kind: Kind;
  id: string;
  number: string;
  date: string;
  supplierName: string;
  /** The return's number, or the financial note's reason. */
  source: string;
  currency: string;
  totalMinorUnits: string;
  /** Financial notes only — a return note is issued with its return. */
  status: FinancialDebitNoteStatusDto | null;
}

/**
 * إشعارات الخصم — one list for both kinds (like the sales side): notes issued by a purchase return
 * (goods went back) and financial notes (supplier discount, price difference, allowance — no
 * goods). "New" creates a financial note; a return note is issued by confirming its return.
 */
export function DebitNotesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const raw = params.get('type') as TypeTab | null;
  const tab: TypeTab = raw && TYPE_TABS.includes(raw) ? raw : 'all';
  const { data: notes, isLoading } = usePurchaseDebitNotes();
  const { data: financialNotes, isLoading: financialLoading } = useFinancialDebitNotes();
  const { data: suppliers } = useSuppliers();

  const allRows = useMemo<Row[]>(() => {
    const supplierName = new Map((suppliers ?? []).map((s) => [s.id, s.name]));
    const returnRows: Row[] = (notes ?? []).map((note) => ({
      kind: 'return',
      id: note.id,
      number: note.debitNoteNumber,
      date: note.debitNoteDate,
      supplierName: supplierName.get(note.supplierId) ?? '—',
      source: note.returnNumber ?? '—',
      currency: note.totalAmount.currency,
      totalMinorUnits: note.totalAmount.amountMinorUnits,
      status: null,
    }));
    const financialRows: Row[] = (financialNotes ?? []).map((note) => ({
      kind: 'financial',
      id: note.id,
      number: note.noteNumber,
      date: note.noteDate,
      supplierName: note.supplierName ?? supplierName.get(note.supplierId) ?? '—',
      source: t(`purchases.financialDebitNotes.reasons.${note.reason}`),
      currency: note.currency,
      totalMinorUnits: note.totalAmount.amountMinorUnits,
      status: note.status,
    }));
    return [...returnRows, ...financialRows].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }, [notes, financialNotes, suppliers, t]);

  const counts = useMemo(() => {
    const result: Record<TypeTab, number> = { all: allRows.length, return: 0, financial: 0 };
    for (const row of allRows) result[row.kind] += 1;
    return result;
  }, [allRows]);
  const rows = useMemo(() => allRows.filter((row) => tab === 'all' || row.kind === tab), [allRows, tab]);

  const columns = useMemo<ColumnDef<Row>[]>(
    () => [
      {
        accessorKey: 'number',
        header: t('purchases.debitNotes.number'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.number}</span>,
      },
      {
        id: 'date',
        header: t('documents.date'),
        accessorFn: (row) => formatDate(row.date),
        cell: ({ getValue }) => <span className="tabular-nums">{String(getValue())}</span>,
      },
      { accessorKey: 'supplierName', header: t('purchases.purchaseOrders.supplier') },
      {
        id: 'kind',
        header: t('purchases.debitNotes.kind'),
        accessorFn: (row) => t(`purchases.debitNotes.kinds.${row.kind}`),
        cell: ({ row }) => (
          <Badge variant={row.original.kind === 'return' ? 'neutral' : 'info'}>
            {t(`purchases.debitNotes.kinds.${row.original.kind}`)}
          </Badge>
        ),
      },
      {
        accessorKey: 'source',
        header: t('purchases.debitNotes.source'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.source}</span>,
      },
      {
        id: 'total',
        header: () => <div className="text-end">{t('documents.total')}</div>,
        accessorFn: (row) => row.totalMinorUnits,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalMinorUnits} currency={row.original.currency} />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        accessorFn: (row) => (row.status ? t(`purchases.financialDebitNotes.status.${row.status}`) : ''),
        cell: ({ row }) =>
          row.original.status ? (
            <Badge variant={FINANCIAL_DEBIT_NOTE_STATUS_VARIANT[row.original.status]} dot>
              {t(`purchases.financialDebitNotes.status.${row.original.status}`)}
            </Badge>
          ) : (
            <Badge variant="info" dot>
              {t('purchases.debitNotes.issued')}
            </Badge>
          ),
      },
    ],
    [t],
  );

  return (
    <div className="grid gap-5">
      <PageHeader
        title={t('purchases.debitNotes.title')}
        description={t('purchases.debitNotes.subtitle')}
        actions={
          <Can permission={PURCH.create}>
            <Button asChild>
              <Link to={`${FINANCIAL_DEBIT_NOTES_PATH}/new`}>
                <Plus />
                {t('purchases.financialDebitNotes.new')}
              </Link>
            </Button>
          </Can>
        }
      />
      <DataTable
        columns={columns}
        data={rows}
        isLoading={isLoading || financialLoading}
        searchable
        searchPlaceholder={t('purchases.debitNotes.search')}
        toolbar={
          <StatusTabs
            tabs={TYPE_TABS}
            value={tab}
            onChange={(next) => setParams(next === 'all' ? {} : { type: next }, { replace: true })}
            label={(next) => (next === 'all' ? t('documents.all') : t(`purchases.debitNotes.kinds.${next}`))}
            counts={counts}
          />
        }
        onRowClick={(row) =>
          navigate(row.kind === 'return' ? `${DEBIT_NOTES_PATH}/${row.id}` : `${FINANCIAL_DEBIT_NOTES_PATH}/${row.id}`)
        }
      />
    </div>
  );
}
