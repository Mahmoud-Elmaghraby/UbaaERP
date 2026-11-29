import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { documentNumberLabel } from '../../../../lib/document-number';
import type { ColumnDef } from '@tanstack/react-table';
import type { PurchaseReturnDto, PurchaseReturnStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { Plus, Undo2 } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { PURCHASE_RETURN_STATUS_VARIANT, PURCHASE_RETURNS_PATH, purchaseReturnStatusLabelKey } from './purchase-return-status';
import { PURCH } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'confirmed', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/**
 * مرتجعات المشتريات — server-paged (gap #59): status tabs with counts, date / branch filters, search by return /
 * receipt number or supplier, the value of each return's debit note with totals of the whole result, export.
 */
export function PurchaseReturnsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<PurchaseReturnDto>[]>(
    () => [
      {
        accessorKey: 'returnNumber',
        header: t('purchases.purchaseReturns.returnNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{documentNumberLabel(row.original.returnNumber, t)}</span>,
      },
      {
        id: 'returnDate',
        header: t('purchases.purchaseReturns.returnDate'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.returnDate ?? row.original.createdAt)}</span>,
      },
      {
        id: 'receipt',
        header: t('purchases.purchaseReturns.goodsReceipt'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.receiptNumber ?? '—'}</span>,
      },
      { id: 'supplier', header: t('purchases.purchaseOrders.supplier'), cell: ({ row }) => row.original.supplierName ?? '—' },
      {
        id: 'total',
        header: () => <div className={AMOUNT_CELL}>{t('documents.total')}</div>,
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
          <Badge variant={PURCHASE_RETURN_STATUS_VARIANT[row.original.status]} dot>
            {t(purchaseReturnStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${PURCHASE_RETURNS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.purchaseReturns.newReturn')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<PurchaseReturnDto, StatusTab>
      title={t('purchases.tabs.purchaseReturns')}
      description={t('purchases.purchaseReturns.subtitle')}
      newButton={newButton}
      path="/purchase-returns"
      queryKey={['purchase-returns']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(purchaseReturnStatusLabelKey(tab as PurchaseReturnStatusDto)))}
      partyKey="supplierId"
      columns={columns}
      searchPlaceholder={t('purchases.purchaseReturns.search')}
      onRowClick={(row) => navigate(`${PURCHASE_RETURNS_PATH}/${row.id}`)}
      empty={{ icon: <Undo2 />, title: t('purchases.tabs.purchaseReturns'), description: t('purchases.purchaseReturns.subtitle') }}
      totals={{ count: (count) => t('list.count', { count }) }}
      exportSpec={{
        fileName: 'purchase-returns',
        header: [t('purchases.purchaseReturns.returnNumber'), t('purchases.purchaseReturns.returnDate'), t('purchases.purchaseReturns.goodsReceipt'), t('purchases.purchaseOrders.supplier'), t('documents.total'), t('common.status')],
        row: (row) => [
          row.returnNumber,
          row.returnDate ?? '',
          row.receiptNumber ?? '',
          row.supplierName ?? '',
          row.totalMinorUnits ? Number(minorUnitsToDecimalString(row.totalMinorUnits)) : null,
          t(purchaseReturnStatusLabelKey(row.status)),
        ],
      }}
    />
  );
}
