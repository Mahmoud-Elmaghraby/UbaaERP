import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { SalesOrderListItemDto, SalesOrderStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { ClipboardList, Plus } from 'lucide-react';

import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { SALES_ORDER_STATUS_VARIANT, SALES_ORDERS_PATH, salesOrderStatusLabelKey } from './sales-order-status';
import { SALES } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'confirmed', 'partially_delivered', 'fully_delivered', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/** Share of the order's total already invoiced (non-cancelled invoices), 0–100. */
function invoicedPercent(row: SalesOrderListItemDto): number | null {
  if (!row.totalAmount || row.invoicedMinorUnits === undefined) return null;
  const total = BigInt(row.totalAmount.amountMinorUnits);
  if (total <= 0n) return null;
  return Math.min(100, Math.max(0, Number((BigInt(row.invoicedMinorUnits) * 100n) / total)));
}

/** أوامر البيع — server-paged (gap #59): status tabs with counts, date / branch filters, search, invoiced progress, export. */
export function SalesOrdersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<SalesOrderListItemDto>[]>(
    () => [
      {
        accessorKey: 'soNumber',
        header: t('sales.salesOrders.soNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.soNumber}</span>,
      },
      {
        id: 'date',
        header: t('sales.salesOrders.date'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.createdAt)}</span>,
      },
      { id: 'customer', header: t('sales.salesOrders.customer'), cell: ({ row }) => row.original.customerName ?? '—' },
      {
        id: 'total',
        header: () => <div className="text-end">{t('sales.salesOrders.totalAmount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalAmount?.amountMinorUnits} currency={row.original.totalAmount?.currency} />
          </div>
        ),
      },
      {
        id: 'invoiced',
        header: t('sales.salesOrders.invoiced'),
        cell: ({ row }) => {
          const pct = invoicedPercent(row.original);
          if (pct === null || row.original.status === 'draft' || row.original.status === 'cancelled') {
            return <span className="text-muted-foreground">—</span>;
          }
          return (
            <div className="flex items-center gap-2">
              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">{pct}%</span>
            </div>
          );
        },
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={SALES_ORDER_STATUS_VARIANT[row.original.status]} dot>
            {t(salesOrderStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${SALES_ORDERS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('sales.salesOrders.newOrder')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<SalesOrderListItemDto, StatusTab>
      title={t('sales.tabs.salesOrders')}
      description={t('sales.salesOrders.subtitle')}
      newButton={newButton}
      path="/sales-orders"
      queryKey={['sales-orders']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(salesOrderStatusLabelKey(tab as SalesOrderStatusDto)))}
      partyKey="customerId"
      columns={columns}
      searchPlaceholder={t('sales.salesOrders.search')}
      onRowClick={(row) => navigate(`${SALES_ORDERS_PATH}/${row.id}`)}
      empty={{ icon: <ClipboardList />, title: t('sales.tabs.salesOrders'), description: t('sales.salesOrders.subtitle') }}
      exportSpec={{
        fileName: 'sales-orders',
        header: [
          t('sales.salesOrders.soNumber'),
          t('sales.salesOrders.date'),
          t('sales.salesOrders.customer'),
          t('sales.salesOrders.totalAmount'),
          t('sales.salesOrders.invoiced'),
          t('common.status'),
        ],
        row: (row) => [
          row.soNumber,
          formatDate(row.createdAt),
          row.customerName ?? '',
          row.totalAmount ? Number(minorUnitsToDecimalString(row.totalAmount.amountMinorUnits)) : null,
          row.invoicedMinorUnits !== undefined ? Number(minorUnitsToDecimalString(row.invoicedMinorUnits)) : null,
          t(salesOrderStatusLabelKey(row.status)),
        ],
      }}
    />
  );
}
