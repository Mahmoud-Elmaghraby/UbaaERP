import { useCallback, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { PurchaseDebitNoteRegisterRowDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { FilePlus, Plus } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { PURCH } from '../../../../lib/permissions';
import {
  FINANCIAL_DEBIT_NOTE_STATUS_VARIANT,
  FINANCIAL_DEBIT_NOTES_PATH,
} from '../financial-debit-notes/financial-debit-note-status';

export const DEBIT_NOTES_PATH = '/purchases/debit-notes';

type TypeTab = 'all' | PurchaseDebitNoteRegisterRowDto['kind'];
const TYPE_TABS: readonly TypeTab[] = ['all', 'return', 'financial'];

/**
 * إشعارات الخصم — one server-paged list for both kinds, like the sales side (gap #59): notes issued by a purchase
 * return and financial notes (discount, price difference, allowance — no goods). Kind tabs with counts, date / branch
 * filters, search, totals of the whole result, export.
 */
export function DebitNotesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const source = useCallback(
    (row: PurchaseDebitNoteRegisterRowDto) => (row.kind === 'return' ? row.source : t(`purchases.financialDebitNotes.reasons.${row.source}`)),
    [t],
  );
  const statusLabel = useCallback(
    (row: PurchaseDebitNoteRegisterRowDto) => (row.status ? t(`purchases.financialDebitNotes.status.${row.status}`) : t('purchases.debitNotes.issued')),
    [t],
  );

  const columns = useMemo<ColumnDef<PurchaseDebitNoteRegisterRowDto>[]>(
    () => [
      {
        accessorKey: 'number',
        header: t('purchases.debitNotes.number'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.number}</span>,
      },
      { id: 'date', header: t('documents.date'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.date)}</span> },
      { id: 'supplier', header: t('purchases.purchaseOrders.supplier'), cell: ({ row }) => row.original.supplierName },
      {
        id: 'kind',
        header: t('purchases.debitNotes.kind'),
        cell: ({ row }) => (
          <Badge variant={row.original.kind === 'return' ? 'neutral' : 'info'}>{t(`purchases.debitNotes.kinds.${row.original.kind}`)}</Badge>
        ),
      },
      { id: 'source', header: t('purchases.debitNotes.source'), cell: ({ row }) => <span className="tabular-nums">{source(row.original)}</span> },
      {
        id: 'total',
        header: () => <div className="text-end">{t('documents.total')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalMinorUnits} currency={row.original.currency} />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={row.original.status ? FINANCIAL_DEBIT_NOTE_STATUS_VARIANT[row.original.status] : 'info'} dot>
            {statusLabel(row.original)}
          </Badge>
        ),
      },
    ],
    [t, source, statusLabel],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${FINANCIAL_DEBIT_NOTES_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.financialDebitNotes.new')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<PurchaseDebitNoteRegisterRowDto, TypeTab>
      title={t('purchases.debitNotes.title')}
      description={t('purchases.debitNotes.subtitle')}
      newButton={newButton}
      path="/purchase-debit-notes/register"
      queryKey={['purchase-debit-notes', 'register']}
      tabs={TYPE_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(`purchases.debitNotes.kinds.${tab}`))}
      partyKey="supplierId"
      columns={columns}
      searchPlaceholder={t('purchases.debitNotes.search')}
      onRowClick={(row) => navigate(row.kind === 'return' ? `${DEBIT_NOTES_PATH}/${row.id}` : `${FINANCIAL_DEBIT_NOTES_PATH}/${row.id}`)}
      empty={{ icon: <FilePlus />, title: t('purchases.debitNotes.title'), description: t('purchases.debitNotes.subtitle') }}
      totals={{ count: (count) => t('list.count', { count }) }}
      exportSpec={{
        fileName: 'debit-notes',
        header: [t('purchases.debitNotes.number'), t('documents.date'), t('purchases.purchaseOrders.supplier'), t('purchases.debitNotes.kind'), t('purchases.debitNotes.source'), t('documents.total'), t('common.status')],
        row: (row) => [
          row.number,
          row.date,
          row.supplierName,
          t(`purchases.debitNotes.kinds.${row.kind}`),
          source(row),
          Number(minorUnitsToDecimalString(row.totalMinorUnits)),
          statusLabel(row),
        ],
      }}
    />
  );
}
