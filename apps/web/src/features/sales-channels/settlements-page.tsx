import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { ChannelSettlementSummaryDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { Store } from 'lucide-react';

import { minorUnitsToDecimalString } from '../../lib/money';
import { Amount, AMOUNT_CELL } from '../../components/amount';
import { ServerDocumentList } from '../../components/list/server-document-list';
import { SelectFilter } from '../../components/list/select-filter';
import { useSalesChannels } from './api';
import { SALES } from '../../lib/permissions';

export const SETTLEMENTS_PATH = '/sales/settlements';

type SettlementTab = 'all' | 'draft' | 'posted' | 'cancelled';
const TABS: readonly SettlementTab[] = ['all', 'draft', 'posted', 'cancelled'];
const FILTER_KEYS = ['channel'] as const;

function moneyCell(value: { amountMinorUnits: string; currency: string }, strong = false) {
  return (
    <div className={`${AMOUNT_CELL} ${strong ? 'font-semibold' : ''}`}>
      <Amount value={value.amountMinorUnits} currency={value.currency} />
    </div>
  );
}

/**
 * Sales › Marketplace settlements, server-paged (gap #59): status tabs with counts, channel / statement date /
 * branch filters, search by number / statement reference / channel, the net payout of the whole result, Excel export.
 */
export function SettlementsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: channels = [] } = useSalesChannels();
  const channelOptions = useMemo(() => channels.map((c) => ({ id: c.id, name: c.name })), [channels]);

  const columns = useMemo<ColumnDef<ChannelSettlementSummaryDto>[]>(
    () => [
      {
        id: 'number',
        header: t('settlements.number'),
        cell: ({ row }) => (
          <Link className="font-medium text-primary hover:underline" to={`${SETTLEMENTS_PATH}/${row.original.id}`} onClick={(e) => e.stopPropagation()}>
            {row.original.settlementNumber}
          </Link>
        ),
      },
      { id: 'channel', header: t('settlements.channel'), cell: ({ row }) => row.original.salesChannelName },
      { id: 'date', header: t('settlements.statementDate'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.statementDate}</span> },
      { id: 'reference', header: t('settlements.reference'), cell: ({ row }) => row.original.statementReference ?? '—' },
      { id: 'orders', header: () => <div className={AMOUNT_CELL}>{t('settlements.orders')}</div>, cell: ({ row }) => moneyCell(row.original.ordersTotal) },
      { id: 'refunds', header: () => <div className={AMOUNT_CELL}>{t('settlements.refunds')}</div>, cell: ({ row }) => moneyCell(row.original.refundsTotal) },
      { id: 'fees', header: () => <div className={AMOUNT_CELL}>{t('settlements.fees')}</div>, cell: ({ row }) => moneyCell(row.original.feesTotal) },
      { id: 'net', header: () => <div className={AMOUNT_CELL}>{t('settlements.net')}</div>, cell: ({ row }) => moneyCell(row.original.netPayout, true) },
      {
        id: 'status',
        header: t('settlements.status'),
        cell: ({ row }) => (
          <Badge variant={row.original.status === 'posted' ? 'success' : row.original.status === 'draft' ? 'warning' : 'neutral'} dot>
            {t(`settlements.statuses.${row.original.status}`)}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${SETTLEMENTS_PATH}/new`}>{t('settlements.new')}</Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<ChannelSettlementSummaryDto, SettlementTab>
      title={t('settlements.title')}
      description={t('settlements.subtitle')}
      newButton={newButton}
      path="/channel-settlements"
      queryKey={['channel-settlements']}
      tabs={TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`settlements.statuses.${tab}`))}
      extraFilterKeys={FILTER_KEYS}
      extraQuery={(params) => ({ channelId: params.get('channel') ?? undefined })}
      toolbarExtra={({ params, update }) => (
        <SelectFilter
          value={params.get('channel')}
          onChange={(channel) => update({ channel })}
          options={channelOptions}
          allLabel={t('settlements.allChannels')}
          label={t('settlements.channel')}
          className="w-48"
        />
      )}
      branchColumn={false}
      columns={columns}
      searchPlaceholder={t('settlements.search')}
      onRowClick={(row) => navigate(`${SETTLEMENTS_PATH}/${row.id}`)}
      empty={{ icon: <Store className="h-6 w-6" />, title: t('settlements.empty'), description: t('settlements.subtitle') }}
      totals={{ count: (count) => t('settlements.count', { count }) }}
      exportSpec={{
        fileName: 'channel-settlements',
        header: [
          t('settlements.number'),
          t('settlements.channel'),
          t('settlements.statementDate'),
          t('settlements.reference'),
          t('settlements.orders'),
          t('settlements.refunds'),
          t('settlements.fees'),
          t('settlements.net'),
          t('settlements.status'),
        ],
        row: (s) => [
          s.settlementNumber,
          s.salesChannelName,
          s.statementDate,
          s.statementReference ?? '',
          Number(minorUnitsToDecimalString(s.ordersTotal.amountMinorUnits)),
          Number(minorUnitsToDecimalString(s.refundsTotal.amountMinorUnits)),
          Number(minorUnitsToDecimalString(s.feesTotal.amountMinorUnits)),
          Number(minorUnitsToDecimalString(s.netPayout.amountMinorUnits)),
          t(`settlements.statuses.${s.status}`),
        ],
      }}
    />
  );
}
