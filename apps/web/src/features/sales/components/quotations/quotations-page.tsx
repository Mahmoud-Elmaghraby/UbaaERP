import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { QuotationListItemDto, QuotationStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can, cn } from '@erp-platform/ui';
import { FileText, Plus } from 'lucide-react';

import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate, todayIso } from '../../../../lib/format-date';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { QUOTATION_STATUS_VARIANT, QUOTATIONS_PATH, isQuotationExpired, quotationStatusLabelKey } from './quotation-status';
import { SALES } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'sent', 'accepted', 'rejected', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/** عروض الأسعار — server-paged (gap #59): status tabs with counts, date / branch filters, search, Excel export. */
export function QuotationsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<QuotationListItemDto>[]>(() => {
    const today = todayIso();
    return [
      {
        accessorKey: 'quotationNumber',
        header: t('sales.quotations.quotationNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.quotationNumber}</span>,
      },
      {
        id: 'date',
        header: t('sales.quotations.date'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.createdAt)}</span>,
      },
      { id: 'customer', header: t('sales.quotations.customer'), cell: ({ row }) => row.original.customerName ?? '—' },
      {
        id: 'validUntilDate',
        header: t('sales.quotations.validUntilDate'),
        cell: ({ row }) => {
          const expired = isQuotationExpired(row.original, today);
          return row.original.validUntilDate ? (
            <span className={cn('tabular-nums', expired && 'font-medium text-danger')}>{formatDate(row.original.validUntilDate)}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          );
        },
      },
      {
        id: 'total',
        header: () => <div className="text-end">{t('sales.quotations.totalAmount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalAmount?.amountMinorUnits} currency={row.original.totalAmount?.currency} />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={QUOTATION_STATUS_VARIANT[row.original.status]} dot>
            {t(quotationStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ];
  }, [t]);

  const newButton = (
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${QUOTATIONS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('sales.quotations.newQuotation')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<QuotationListItemDto, StatusTab>
      title={t('sales.tabs.quotations')}
      description={t('sales.quotations.subtitle')}
      newButton={newButton}
      path="/quotations"
      queryKey={['quotations']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(quotationStatusLabelKey(tab as QuotationStatusDto)))}
      partyKey="customerId"
      columns={columns}
      searchPlaceholder={t('sales.quotations.search')}
      onRowClick={(row) => navigate(`${QUOTATIONS_PATH}/${row.id}`)}
      empty={{ icon: <FileText />, title: t('sales.tabs.quotations'), description: t('sales.quotations.subtitle') }}
      exportSpec={{
        fileName: 'quotations',
        header: [
          t('sales.quotations.quotationNumber'),
          t('sales.quotations.date'),
          t('sales.quotations.customer'),
          t('sales.quotations.validUntilDate'),
          t('sales.quotations.totalAmount'),
          t('common.status'),
        ],
        row: (row) => [
          row.quotationNumber,
          formatDate(row.createdAt),
          row.customerName ?? '',
          row.validUntilDate ?? '',
          row.totalAmount ? Number(minorUnitsToDecimalString(row.totalAmount.amountMinorUnits)) : null,
          t(quotationStatusLabelKey(row.status)),
        ],
      }}
    />
  );
}
