import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { PurchaseRequisitionDto, PurchaseRequisitionStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { ClipboardList, Plus } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import {
  PURCHASE_REQUISITION_STATUS_VARIANT,
  PURCHASE_REQUISITIONS_PATH,
  purchaseRequisitionStatusLabelKey,
} from './purchase-requisition-status';
import { PURCH } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'submitted', 'approved', 'rejected', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/** طلبات الشراء — server-paged (gap #59): status tabs with counts, date / branch filters, search by number, requester or notes, export. */
export function PurchaseRequisitionsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<PurchaseRequisitionDto>[]>(
    () => [
      {
        accessorKey: 'requisitionNumber',
        header: t('purchases.purchaseRequisitions.requisitionNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.requisitionNumber}</span>,
      },
      { id: 'date', header: t('documents.date'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.createdAt)}</span> },
      { id: 'requester', header: t('purchases.purchaseRequisitions.requestedBy'), cell: ({ row }) => row.original.requesterName ?? '—' },
      {
        id: 'neededByDate',
        header: t('purchases.purchaseRequisitions.neededByDate'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.neededByDate ? formatDate(row.original.neededByDate) : '—'}</span>,
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={PURCHASE_REQUISITION_STATUS_VARIANT[row.original.status]} dot>
            {t(purchaseRequisitionStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${PURCHASE_REQUISITIONS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.purchaseRequisitions.newRequisition')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<PurchaseRequisitionDto, StatusTab>
      title={t('purchases.tabs.purchaseRequisitions')}
      description={t('purchases.purchaseRequisitions.subtitle')}
      newButton={newButton}
      path="/purchase-requisitions"
      queryKey={['purchase-requisitions']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(purchaseRequisitionStatusLabelKey(tab as PurchaseRequisitionStatusDto)))}
      columns={columns}
      searchPlaceholder={t('purchases.purchaseRequisitions.search')}
      onRowClick={(row) => navigate(`${PURCHASE_REQUISITIONS_PATH}/${row.id}`)}
      empty={{ icon: <ClipboardList />, title: t('purchases.tabs.purchaseRequisitions'), description: t('purchases.purchaseRequisitions.subtitle') }}
      exportSpec={{
        fileName: 'purchase-requisitions',
        header: [t('purchases.purchaseRequisitions.requisitionNumber'), t('documents.date'), t('purchases.purchaseRequisitions.requestedBy'), t('purchases.purchaseRequisitions.neededByDate'), t('common.status')],
        row: (row) => [row.requisitionNumber, formatDate(row.createdAt), row.requesterName ?? '', row.neededByDate ?? '', t(purchaseRequisitionStatusLabelKey(row.status))],
      }}
    />
  );
}
