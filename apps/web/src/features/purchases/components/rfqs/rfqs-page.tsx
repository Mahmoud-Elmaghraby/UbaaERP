import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { RfqDto, RfqStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { FileQuestion, Plus } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { RFQ_STATUS_VARIANT, RFQS_PATH, rfqStatusLabelKey } from './rfq-status';
import { PURCH } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'sent', 'closed', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/** طلبات عروض الأسعار — server-paged (gap #59): status tabs with counts, date filter, search by number, requisition or notes, export. */
export function RfqsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<RfqDto>[]>(
    () => [
      {
        accessorKey: 'rfqNumber',
        header: t('purchases.rfqs.rfqNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.rfqNumber}</span>,
      },
      { id: 'date', header: t('documents.date'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.createdAt)}</span> },
      {
        id: 'requisition',
        header: t('purchases.rfqs.sourceRequisition'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.requisitionNumber ?? '—'}</span>,
      },
      { id: 'notes', header: t('documents.notes'), cell: ({ row }) => row.original.notes ?? '' },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={RFQ_STATUS_VARIANT[row.original.status]} dot>
            {t(rfqStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${RFQS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.rfqs.newRfq')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<RfqDto, StatusTab>
      title={t('purchases.tabs.rfqs')}
      description={t('purchases.rfqs.subtitle')}
      newButton={newButton}
      path="/rfqs"
      queryKey={['rfqs']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(rfqStatusLabelKey(tab as RfqStatusDto)))}
      branches={false}
      columns={columns}
      searchPlaceholder={t('purchases.rfqs.search')}
      onRowClick={(row) => navigate(`${RFQS_PATH}/${row.id}`)}
      empty={{ icon: <FileQuestion />, title: t('purchases.tabs.rfqs'), description: t('purchases.rfqs.subtitle') }}
      exportSpec={{
        fileName: 'rfqs',
        header: [t('purchases.rfqs.rfqNumber'), t('documents.date'), t('purchases.rfqs.sourceRequisition'), t('documents.notes'), t('common.status')],
        row: (row) => [row.rfqNumber, formatDate(row.createdAt), row.requisitionNumber ?? '', row.notes ?? '', t(rfqStatusLabelKey(row.status))],
      }}
    />
  );
}
