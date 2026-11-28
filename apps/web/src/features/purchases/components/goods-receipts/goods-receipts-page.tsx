import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { GoodsReceiptDto, GoodsReceiptStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { PackageCheck, Plus } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { GOODS_RECEIPT_STATUS_VARIANT, GOODS_RECEIPTS_PATH, goodsReceiptStatusLabelKey } from './goods-receipt-status';
import { PURCH } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'confirmed', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/**
 * استلامات البضاعة — server-paged (gap #59): status tabs with counts, date / branch (the warehouse's) filters, search
 * by receipt / order number or supplier, export. Each row carries its order, supplier and warehouse.
 */
export function GoodsReceiptsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<GoodsReceiptDto>[]>(
    () => [
      {
        accessorKey: 'receiptNumber',
        header: t('purchases.goodsReceipts.receiptNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.receiptNumber}</span>,
      },
      {
        id: 'receivedDate',
        header: t('purchases.goodsReceipts.receivedDate'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.receivedDate ?? row.original.createdAt)}</span>,
      },
      {
        id: 'poNumber',
        header: t('purchases.goodsReceipts.purchaseOrder'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.purchaseOrderNumber ?? '—'}</span>,
      },
      { id: 'supplier', header: t('purchases.purchaseOrders.supplier'), cell: ({ row }) => row.original.supplierName ?? '—' },
      { id: 'warehouse', header: t('purchases.goodsReceipts.warehouse'), cell: ({ row }) => <span className="text-muted-foreground">{row.original.warehouseName ?? '—'}</span> },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={GOODS_RECEIPT_STATUS_VARIANT[row.original.status]} dot>
            {t(goodsReceiptStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${GOODS_RECEIPTS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.goodsReceipts.newReceipt')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<GoodsReceiptDto, StatusTab>
      title={t('purchases.tabs.goodsReceipts')}
      description={t('purchases.goodsReceipts.subtitle')}
      newButton={newButton}
      path="/goods-receipts"
      queryKey={['goods-receipts']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(goodsReceiptStatusLabelKey(tab as GoodsReceiptStatusDto)))}
      partyKey="supplierId"
      branchColumn={false}
      columns={columns}
      searchPlaceholder={t('purchases.goodsReceipts.search')}
      onRowClick={(row) => navigate(`${GOODS_RECEIPTS_PATH}/${row.id}`)}
      empty={{ icon: <PackageCheck />, title: t('purchases.tabs.goodsReceipts'), description: t('purchases.goodsReceipts.subtitle') }}
      exportSpec={{
        fileName: 'goods-receipts',
        header: [t('purchases.goodsReceipts.receiptNumber'), t('purchases.goodsReceipts.receivedDate'), t('purchases.goodsReceipts.purchaseOrder'), t('purchases.purchaseOrders.supplier'), t('purchases.goodsReceipts.warehouse'), t('common.status')],
        row: (row) => [row.receiptNumber, row.receivedDate ?? '', row.purchaseOrderNumber ?? '', row.supplierName ?? '', row.warehouseName ?? '', t(goodsReceiptStatusLabelKey(row.status))],
      }}
    />
  );
}
