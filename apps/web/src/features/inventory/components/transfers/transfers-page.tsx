import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeftRight, Clock, Plus } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { StockTransferDto, StockTransferStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';

import { STOCK_TRANSFERS_KEY } from '../../api/stock-documents/queries';
import { useWarehouses } from '../../api/warehouses/queries';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { SelectFilter } from '../../../../components/list/select-filter';
import { INV } from '../../../../lib/permissions';
import { TRANSFER_STATUS_VARIANT, TRANSFERS_PATH } from '../../lib/document-status';

type TransferTab = 'all' | StockTransferStatusDto;
const TABS: readonly TransferTab[] = ['all', 'draft', 'in_transit', 'received', 'cancelled'];
const FILTER_KEYS = ['fromWh', 'toWh', 'late'] as const;

/**
 * التحويلات بين المخازن — server-paged (gap #59): status tabs with counts (in transit included), from / to warehouse,
 * date and branch filters (a transfer shows in the sending and the receiving branch), search by number / warehouse /
 * notes, Excel export. A row opens the transfer.
 */
export function StockTransfersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: warehouses } = useWarehouses();

  const columns = useMemo<ColumnDef<StockTransferDto>[]>(
    () => [
      {
        id: 'number',
        header: t('inventory.transfers.number'),
        cell: ({ row }) => (
          <Link className="font-medium text-primary hover:underline" to={`${TRANSFERS_PATH}/${row.original.id}`} onClick={(e) => e.stopPropagation()}>
            {row.original.transferNumber}
          </Link>
        ),
      },
      { id: 'from', header: t('inventory.transfers.from'), cell: ({ row }) => row.original.fromWarehouseName ?? '—' },
      { id: 'to', header: t('inventory.transfers.to'), cell: ({ row }) => row.original.toWarehouseName ?? '—' },
      { id: 'date', header: t('inventory.transfers.date'), cell: ({ row }) => <span className="tabular-nums">{row.original.transferDate}</span> },
      {
        id: 'status',
        header: t('inventory.transfers.status'),
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge variant={TRANSFER_STATUS_VARIANT[row.original.status]} dot>
              {t(`inventory.transfers.statuses.${row.original.status}`)}
            </Badge>
            {/* W7: in transit longer than the inventory setting allows — the receiving side should look. */}
            {row.original.late ? <Badge variant="danger">{t('inventory.transfers.late')}</Badge> : null}
          </span>
        ),
      },
      {
        id: 'notes',
        header: t('documents.notes'),
        cell: ({ row }) => <span className="block max-w-64 truncate text-muted-foreground">{row.original.notes ?? ''}</span>,
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={INV.transfersManage}>
      <Button onClick={() => navigate(`${TRANSFERS_PATH}/new`)}>
        <Plus />
        {t('inventory.transfers.new')}
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<StockTransferDto, TransferTab>
      title={t('inventory.transfers.title')}
      description={t('inventory.transfers.description')}
      newButton={newButton}
      path="/stock-transfers"
      queryKey={STOCK_TRANSFERS_KEY}
      tabs={TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`inventory.transfers.statuses.${tab}`))}
      branchColumn={false}
      extraFilterKeys={FILTER_KEYS}
      extraQuery={(params) => ({
        fromWarehouseId: params.get('fromWh') ?? undefined,
        toWarehouseId: params.get('toWh') ?? undefined,
        late: params.get('late') === '1' ? 'true' : undefined,
      })}
      toolbarExtra={({ params, update }) => (
        <>
          <SelectFilter
            value={params.get('fromWh')}
            onChange={(fromWh) => update({ fromWh })}
            options={warehouses ?? []}
            allLabel={t('inventory.transfers.allFrom')}
            label={t('inventory.transfers.from')}
          />
          <SelectFilter
            value={params.get('toWh')}
            onChange={(toWh) => update({ toWh })}
            options={warehouses ?? []}
            allLabel={t('inventory.transfers.allTo')}
            label={t('inventory.transfers.to')}
          />
          <Button
            variant={params.get('late') === '1' ? 'default' : 'outline'}
            size="sm"
            aria-pressed={params.get('late') === '1'}
            onClick={() => update({ late: params.get('late') === '1' ? null : '1' })}
          >
            <Clock />
            {t('inventory.transfers.lateOnly')}
          </Button>
        </>
      )}
      columns={columns}
      searchPlaceholder={t('inventory.transfers.search')}
      onRowClick={(transfer) => navigate(`${TRANSFERS_PATH}/${transfer.id}`)}
      empty={{ icon: <ArrowLeftRight />, title: t('inventory.transfers.empty'), description: t('inventory.transfers.description') }}
      exportSpec={{
        fileName: 'stock-transfers',
        header: [
          t('inventory.transfers.number'),
          t('inventory.transfers.from'),
          t('inventory.transfers.to'),
          t('inventory.transfers.date'),
          t('inventory.transfers.status'),
          t('documents.notes'),
        ],
        row: (transfer) => [
          transfer.transferNumber,
          transfer.fromWarehouseName ?? '',
          transfer.toWarehouseName ?? '',
          transfer.transferDate,
          t(`inventory.transfers.statuses.${transfer.status}`) + (transfer.late ? ` — ${t('inventory.transfers.late')}` : ''),
          transfer.notes ?? '',
        ],
      }}
    />
  );
}
