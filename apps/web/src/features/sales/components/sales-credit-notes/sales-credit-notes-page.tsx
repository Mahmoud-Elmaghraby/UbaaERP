import { useCallback, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { SalesCreditNoteRegisterRowDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { FileMinus, Plus } from 'lucide-react';

import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { SALES } from '../../../../lib/permissions';
import {
  FINANCIAL_CREDIT_NOTE_STATUS_VARIANT,
  FINANCIAL_CREDIT_NOTES_PATH,
} from '../financial-credit-notes/financial-credit-note-status';

export const SALES_CREDIT_NOTES_PATH = '/sales/sales-credit-notes';

type TypeTab = 'all' | SalesCreditNoteRegisterRowDto['kind'];
const TYPE_TABS: readonly TypeTab[] = ['all', 'return', 'financial'];

/**
 * الإشعارات الدائنة — one server-paged list for both kinds, like Odoo / Wafeq / Qoyod (gap #59): notes issued by a
 * sales return (goods came back) and financial notes (discount, price difference, allowance — no goods). Kind tabs
 * with counts, date / branch filters, search, totals of the whole result, export. "New" creates a financial note; a
 * return note is issued by confirming its return.
 */
export function SalesCreditNotesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const source = useCallback(
    (row: SalesCreditNoteRegisterRowDto) => (row.kind === 'return' ? row.source : t(`sales.financialCreditNotes.reasons.${row.source}`)),
    [t],
  );
  const statusLabel = useCallback(
    (row: SalesCreditNoteRegisterRowDto) => (row.status ? t(`sales.financialCreditNotes.status.${row.status}`) : t('sales.salesCreditNotes.issued')),
    [t],
  );

  const columns = useMemo<ColumnDef<SalesCreditNoteRegisterRowDto>[]>(
    () => [
      {
        accessorKey: 'number',
        header: t('sales.salesCreditNotes.creditNoteNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.number}</span>,
      },
      {
        id: 'date',
        header: t('sales.salesCreditNotes.createdAt'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.date)}</span>,
      },
      { id: 'customer', header: t('sales.salesCreditNotes.customer'), cell: ({ row }) => row.original.customerName },
      {
        id: 'kind',
        header: t('sales.salesCreditNotes.kind'),
        cell: ({ row }) => (
          <Badge variant={row.original.kind === 'return' ? 'neutral' : 'info'}>
            {t(`sales.salesCreditNotes.kinds.${row.original.kind}`)}
          </Badge>
        ),
      },
      {
        id: 'source',
        header: t('sales.salesCreditNotes.source'),
        cell: ({ row }) => <span className="tabular-nums">{source(row.original)}</span>,
      },
      {
        id: 'total',
        header: () => <div className="text-end">{t('sales.salesCreditNotes.totalAmount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalMinorUnits} currency={row.original.currency} />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) =>
          row.original.status ? (
            <Badge variant={FINANCIAL_CREDIT_NOTE_STATUS_VARIANT[row.original.status]} dot>
              {statusLabel(row.original)}
            </Badge>
          ) : (
            <Badge variant="info" dot>
              {statusLabel(row.original)}
            </Badge>
          ),
      },
    ],
    [t, source, statusLabel],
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
    <ServerDocumentList<SalesCreditNoteRegisterRowDto, TypeTab>
      title={t('sales.tabs.salesCreditNotes')}
      description={t('sales.salesCreditNotes.subtitle')}
      newButton={newButton}
      path="/sales-credit-notes/register"
      queryKey={['sales-credit-notes', 'register']}
      tabs={TYPE_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(`sales.salesCreditNotes.kinds.${tab}`))}
      partyKey="customerId"
      columns={columns}
      searchPlaceholder={t('sales.salesCreditNotes.search')}
      onRowClick={(note) =>
        navigate(note.kind === 'return' ? `${SALES_CREDIT_NOTES_PATH}/${note.id}` : `${FINANCIAL_CREDIT_NOTES_PATH}/${note.id}`)
      }
      empty={{ icon: <FileMinus />, title: t('sales.tabs.salesCreditNotes'), description: t('sales.salesCreditNotes.subtitle') }}
      totals={{ count: (count) => t('list.count', { count }) }}
      exportSpec={{
        fileName: 'credit-notes',
        header: [
          t('sales.salesCreditNotes.creditNoteNumber'),
          t('sales.salesCreditNotes.createdAt'),
          t('sales.salesCreditNotes.customer'),
          t('sales.salesCreditNotes.kind'),
          t('sales.salesCreditNotes.source'),
          t('sales.salesCreditNotes.totalAmount'),
          t('common.status'),
        ],
        row: (row) => [
          row.number,
          row.date,
          row.customerName,
          t(`sales.salesCreditNotes.kinds.${row.kind}`),
          source(row),
          Number(minorUnitsToDecimalString(row.totalMinorUnits)),
          statusLabel(row),
        ],
      }}
    />
  );
}
