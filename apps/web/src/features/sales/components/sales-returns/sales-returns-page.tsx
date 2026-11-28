import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { SalesReturnDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { Plus, Undo2 } from 'lucide-react';

import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { SALES_RETURNS_PATH, SALES_RETURN_STATUS_VARIANT, salesReturnStatusLabelKey } from './sales-return-status';
import { SALES } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'confirmed', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/**
 * مرتجعات المبيعات — server-paged (gap #59): status tabs with counts, date / branch filters, search by return /
 * delivery number or customer, the value of each return's credit note with totals of the whole result, export.
 */
export function SalesReturnsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<SalesReturnDto>[]>(
    () => [
      {
        accessorKey: 'returnNumber',
        header: t('sales.salesReturns.returnNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.returnNumber}</span>,
      },
      {
        id: 'returnDate',
        header: t('sales.salesReturns.returnDate'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.returnDate)}</span>,
      },
      {
        id: 'delivery',
        header: t('sales.salesReturns.delivery'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.deliveryNumber ?? '—'}</span>,
      },
      { id: 'customer', header: t('sales.salesReturns.customer'), cell: ({ row }) => row.original.customerName ?? '—' },
      {
        id: 'total',
        header: () => <div className={AMOUNT_CELL}>{t('list.totals.total')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            {row.original.totalMinorUnits ? (
              <Amount value={row.original.totalMinorUnits} currency={row.original.currency ?? undefined} />
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={SALES_RETURN_STATUS_VARIANT[row.original.status]} dot>
            {t(salesReturnStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${SALES_RETURNS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('sales.salesReturns.newReturn')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<SalesReturnDto, StatusTab>
      title={t('sales.tabs.salesReturns')}
      description={t('sales.salesReturns.subtitle')}
      newButton={newButton}
      path="/sales-returns"
      queryKey={['sales-returns']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(salesReturnStatusLabelKey(tab)))}
      partyKey="customerId"
      columns={columns}
      searchPlaceholder={t('sales.salesReturns.search')}
      onRowClick={(salesReturn) => navigate(`${SALES_RETURNS_PATH}/${salesReturn.id}`)}
      empty={{ icon: <Undo2 />, title: t('sales.tabs.salesReturns'), description: t('sales.salesReturns.subtitle') }}
      totals={{ count: (count) => t('list.count', { count }) }}
      exportSpec={{
        fileName: 'sales-returns',
        header: [
          t('sales.salesReturns.returnNumber'),
          t('sales.salesReturns.returnDate'),
          t('sales.salesReturns.delivery'),
          t('sales.salesReturns.customer'),
          t('list.totals.total'),
          t('common.status'),
        ],
        row: (row) => [
          row.returnNumber,
          row.returnDate ?? '',
          row.deliveryNumber ?? '',
          row.customerName ?? '',
          row.totalMinorUnits ? Number(minorUnitsToDecimalString(row.totalMinorUnits)) : null,
          t(salesReturnStatusLabelKey(row.status)),
        ],
      }}
    />
  );
}
