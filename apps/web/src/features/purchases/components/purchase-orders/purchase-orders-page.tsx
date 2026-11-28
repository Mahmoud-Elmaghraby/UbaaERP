import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { PurchaseOrderDto, PurchaseOrderStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { ClipboardList, Plus } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { PURCHASE_ORDER_STATUS_VARIANT, PURCHASE_ORDERS_PATH, purchaseOrderStatusLabelKey } from './purchase-order-status';
import { PURCH } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'confirmed', 'partially_received', 'fully_received', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/** أوامر الشراء — server-paged (gap #59): status tabs with counts, date / branch filters, search by number or supplier, export. */
export function PurchaseOrdersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<PurchaseOrderDto>[]>(
    () => [
      {
        accessorKey: 'poNumber',
        header: t('purchases.purchaseOrders.poNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.poNumber}</span>,
      },
      { id: 'date', header: t('documents.date'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.createdAt)}</span> },
      { id: 'supplier', header: t('purchases.purchaseOrders.supplier'), cell: ({ row }) => row.original.supplierName ?? '—' },
      {
        id: 'expectedDeliveryDate',
        header: t('purchases.purchaseOrders.expectedDeliveryDate'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.expectedDeliveryDate ? formatDate(row.original.expectedDeliveryDate) : '—'}</span>,
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={PURCHASE_ORDER_STATUS_VARIANT[row.original.status]} dot>
            {t(purchaseOrderStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${PURCHASE_ORDERS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.purchaseOrders.newOrder')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<PurchaseOrderDto, StatusTab>
      title={t('purchases.tabs.purchaseOrders')}
      description={t('purchases.purchaseOrders.subtitle')}
      newButton={newButton}
      path="/purchase-orders"
      queryKey={['purchase-orders']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(purchaseOrderStatusLabelKey(tab as PurchaseOrderStatusDto)))}
      partyKey="supplierId"
      columns={columns}
      searchPlaceholder={t('purchases.purchaseOrders.search')}
      onRowClick={(row) => navigate(`${PURCHASE_ORDERS_PATH}/${row.id}`)}
      empty={{ icon: <ClipboardList />, title: t('purchases.tabs.purchaseOrders'), description: t('purchases.purchaseOrders.subtitle') }}
      exportSpec={{
        fileName: 'purchase-orders',
        header: [t('purchases.purchaseOrders.poNumber'), t('documents.date'), t('purchases.purchaseOrders.supplier'), t('purchases.purchaseOrders.expectedDeliveryDate'), t('common.status')],
        row: (row) => [row.poNumber, formatDate(row.createdAt), row.supplierName ?? '', row.expectedDeliveryDate ?? '', t(purchaseOrderStatusLabelKey(row.status))],
      }}
    />
  );
}
