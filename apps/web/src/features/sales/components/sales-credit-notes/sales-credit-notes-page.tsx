import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { FinancialCreditNoteStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can, DataTable, PageHeader } from '@erp-platform/ui';
import { Plus } from 'lucide-react';

import { useCustomers } from '../../api/customers/queries';
import { useSalesReturns } from '../../api/sales-returns/queries';
import { useSalesCreditNoteDetails, useSalesCreditNotes } from '../../api/sales-credit-notes/queries';
import { useFinancialCreditNotes } from '../../api/financial-credit-notes/queries';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { StatusTabs } from '../../../../components/list/status-tabs';
import { formatDate } from '../../../../lib/format-date';
import { useBranchColumn } from '../../../../components/list/branch-column';
import { SALES } from '../../../../lib/permissions';
import {
  FINANCIAL_CREDIT_NOTE_STATUS_VARIANT,
  FINANCIAL_CREDIT_NOTES_PATH,
} from '../financial-credit-notes/financial-credit-note-status';

export const SALES_CREDIT_NOTES_PATH = '/sales/sales-credit-notes';

type Kind = 'return' | 'financial';
type TypeTab = 'all' | Kind;
const TYPE_TABS: readonly TypeTab[] = ['all', 'return', 'financial'];

interface CreditNoteRow {
  kind: Kind;
  id: string;
  number: string;
  date: string;
  branchId: string | null;
  customerName: string;
  /** The return's number, or the financial note's reason. */
  source: string;
  currency: string;
  /** Minor units; undefined while a return note's totals are still loading. */
  totalMinorUnits: string | undefined;
  /** Financial notes only — a return note is issued with its return. */
  status: FinancialCreditNoteStatusDto | null;
}

/**
 * الإشعارات الدائنة — one list for both kinds, like Odoo / Wafeq / Qoyod: notes issued by a sales
 * return (goods came back) and financial notes (discount, price difference, allowance — no
 * goods). "New" creates a financial note; a return note is issued by confirming its return.
 */
export function SalesCreditNotesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const raw = params.get('type') as TypeTab | null;
  const tab: TypeTab = raw && TYPE_TABS.includes(raw) ? raw : 'all';

  const { data: creditNotes, isLoading } = useSalesCreditNotes();
  const { data: financialNotes, isLoading: financialLoading } = useFinancialCreditNotes();
  const { data: customers } = useCustomers();
  const { data: salesReturns } = useSalesReturns();
  const ids = useMemo(() => (creditNotes ?? []).map((note) => note.id), [creditNotes]);
  const details = useSalesCreditNoteDetails(ids);

  const totalsKey = details.map((q) => q.data?.totalAmount.amountMinorUnits ?? '').join('|');
  const allRows = useMemo<CreditNoteRow[]>(() => {
    const customerById = new Map((customers ?? []).map((c) => [c.id, c.name]));
    const returnById = new Map((salesReturns ?? []).map((r) => [r.id, r.returnNumber]));
    const totalById = new Map(
      details.flatMap((q) => (q.data ? [[q.data.id, q.data.totalAmount.amountMinorUnits] as const] : [])),
    );
    const returnRows: CreditNoteRow[] = (creditNotes ?? []).map((note) => ({
      kind: 'return',
      id: note.id,
      number: note.creditNoteNumber,
      date: String(note.createdAt),
      branchId: note.branchId ?? null,
      customerName: customerById.get(note.customerId) ?? '—',
      source: returnById.get(note.salesReturnId) ?? '—',
      currency: note.currency,
      totalMinorUnits: totalById.get(note.id),
      status: null,
    }));
    const financialRows: CreditNoteRow[] = (financialNotes ?? []).map((note) => ({
      kind: 'financial',
      id: note.id,
      number: note.noteNumber,
      date: note.noteDate,
      branchId: note.branchId,
      customerName: note.customerName ?? customerById.get(note.customerId) ?? '—',
      source: t(`sales.financialCreditNotes.reasons.${note.reason}`),
      currency: note.currency,
      totalMinorUnits: note.totalAmount.amountMinorUnits,
      status: note.status,
    }));
    return [...returnRows, ...financialRows].sort((a, b) => b.date.localeCompare(a.date));
    // `details` is a new array every render; totalsKey tracks its content.
  }, [creditNotes, financialNotes, customers, salesReturns, totalsKey, t]);

  const counts = useMemo(() => {
    const result: Record<TypeTab, number> = { all: allRows.length, return: 0, financial: 0 };
    for (const row of allRows) result[row.kind] += 1;
    return result;
  }, [allRows]);
  const rows = useMemo(() => allRows.filter((row) => tab === 'all' || row.kind === tab), [allRows, tab]);

  const branch = useBranchColumn<CreditNoteRow>();
  const columns = useMemo<ColumnDef<CreditNoteRow>[]>(
    () => [
      {
        accessorKey: 'number',
        header: t('sales.salesCreditNotes.creditNoteNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.number}</span>,
      },
      {
        accessorKey: 'date',
        header: t('sales.salesCreditNotes.createdAt'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.date)}</span>,
      },
      { accessorKey: 'customerName', header: t('sales.salesCreditNotes.customer') },
      {
        id: 'kind',
        header: t('sales.salesCreditNotes.kind'),
        accessorFn: (row) => t(`sales.salesCreditNotes.kinds.${row.kind}`),
        cell: ({ row }) => (
          <Badge variant={row.original.kind === 'return' ? 'neutral' : 'info'}>
            {t(`sales.salesCreditNotes.kinds.${row.original.kind}`)}
          </Badge>
        ),
      },
      {
        accessorKey: 'source',
        header: t('sales.salesCreditNotes.source'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.source}</span>,
      },
      {
        id: 'total',
        header: () => <div className="text-end">{t('sales.salesCreditNotes.totalAmount')}</div>,
        accessorFn: (row) => row.totalMinorUnits ?? '',
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalMinorUnits} currency={row.original.currency} />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        accessorFn: (row) => (row.status ? t(`sales.financialCreditNotes.status.${row.status}`) : ''),
        cell: ({ row }) =>
          row.original.status ? (
            <Badge variant={FINANCIAL_CREDIT_NOTE_STATUS_VARIANT[row.original.status]} dot>
              {t(`sales.financialCreditNotes.status.${row.original.status}`)}
            </Badge>
          ) : (
            <Badge variant="info" dot>
              {t('sales.salesCreditNotes.issued')}
            </Badge>
          ),
      },
    ],
    [t],
  );

  return (
    <div className="grid gap-5">
      <PageHeader
        title={t('sales.tabs.salesCreditNotes')}
        description={t('sales.salesCreditNotes.subtitle')}
        actions={
          <Can permission={SALES.create}>
            <Button asChild>
              <Link to={`${FINANCIAL_CREDIT_NOTES_PATH}/new`}>
                <Plus />
                {t('sales.financialCreditNotes.new')}
              </Link>
            </Button>
          </Can>
        }
      />
      <DataTable
        columns={[...columns.slice(0, 2), ...branch.columns, ...columns.slice(2)]}
        data={branch.filter(rows)}
        toolbar={
          <>
            {branch.control}
            <StatusTabs
              tabs={TYPE_TABS}
              value={tab}
              onChange={(next) => setParams(next === 'all' ? {} : { type: next }, { replace: true })}
              label={(next) => (next === 'all' ? t('documents.all') : t(`sales.salesCreditNotes.kinds.${next}`))}
              counts={counts}
            />
          </>
        }
        isLoading={isLoading || financialLoading}
        searchable
        searchPlaceholder={t('sales.salesCreditNotes.search')}
        onRowClick={(note) =>
          navigate(note.kind === 'return' ? `${SALES_CREDIT_NOTES_PATH}/${note.id}` : `${FINANCIAL_CREDIT_NOTES_PATH}/${note.id}`)
        }
      />
    </div>
  );
}
