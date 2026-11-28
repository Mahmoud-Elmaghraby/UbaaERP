import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { DeliveryDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { Plus, Truck } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { DELIVERIES_PATH, DELIVERY_STATUS_VARIANT, deliveryStatusLabelKey } from './delivery-status';
import { SALES } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'confirmed', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/**
 * التسليمات — server-paged (gap #59): status tabs with counts, date / branch (the warehouse's) filters, search by
 * delivery / order number or customer, export. The API sends the order number, customer and warehouse with each
 * row, so a storekeeper who can't open orders or customers sees them.
 */
export function DeliveriesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<DeliveryDto>[]>(
    () => [
      {
        accessorKey: 'deliveryNumber',
        header: t('sales.deliveries.deliveryNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.deliveryNumber}</span>,
      },
      {
        id: 'deliveryDate',
        header: t('sales.deliveries.deliveryDate'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.deliveryDate)}</span>,
      },
      {
        id: 'soNumber',
        header: t('sales.deliveries.salesOrder'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.salesOrderNumber ?? '—'}</span>,
      },
      { id: 'customer', header: t('sales.deliveries.customer'), cell: ({ row }) => row.original.customerName ?? '—' },
      {
        id: 'warehouse',
        header: t('sales.deliveries.warehouse'),
        cell: ({ row }) => <span className="text-muted-foreground">{row.original.warehouseName ?? '—'}</span>,
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={DELIVERY_STATUS_VARIANT[row.original.status]} dot>
            {t(deliveryStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${DELIVERIES_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('sales.deliveries.newDelivery')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<DeliveryDto, StatusTab>
      title={t('sales.tabs.deliveries')}
      description={t('sales.deliveries.subtitle')}
      newButton={newButton}
      path="/deliveries"
      queryKey={['deliveries']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(deliveryStatusLabelKey(tab)))}
      partyKey="customerId"
      branchColumn={false}
      columns={columns}
      searchPlaceholder={t('sales.deliveries.search')}
      onRowClick={(delivery) => navigate(`${DELIVERIES_PATH}/${delivery.id}`)}
      empty={{ icon: <Truck />, title: t('sales.tabs.deliveries'), description: t('sales.deliveries.subtitle') }}
      exportSpec={{
        fileName: 'deliveries',
        header: [
          t('sales.deliveries.deliveryNumber'),
          t('sales.deliveries.deliveryDate'),
          t('sales.deliveries.salesOrder'),
          t('sales.deliveries.customer'),
          t('sales.deliveries.warehouse'),
          t('common.status'),
        ],
        row: (row) => [
          row.deliveryNumber,
          row.deliveryDate ?? '',
          row.salesOrderNumber ?? '',
          row.customerName ?? '',
          row.warehouseName ?? '',
          t(deliveryStatusLabelKey(row.status)),
        ],
      }}
    />
  );
}
