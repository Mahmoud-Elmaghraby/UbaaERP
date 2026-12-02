import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { ClipboardEdit, Plus } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { StockAdjustmentDto, StockAdjustmentStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';

import { STOCK_ADJUSTMENTS_KEY, useAdjustmentReasons } from '../../api/stock-documents/queries';
import { useWarehouses } from '../../api/warehouses/queries';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { SelectFilter } from '../../../../components/list/select-filter';
import { INV } from '../../../../lib/permissions';
import { ADJUSTMENT_STATUS_VARIANT, ADJUSTMENTS_PATH } from '../../lib/document-status';

type AdjustmentTab = 'all' | StockAdjustmentStatusDto;
const TABS: readonly AdjustmentTab[] = ['all', 'draft', 'posted', 'cancelled'];
const FILTER_KEYS = ['warehouse'] as const;

/**
 * تسويات المخزون — every manual stock change, numbered (ADJ-); server-paged (gap #59): status tabs with counts,
 * warehouse / date / branch filters (the warehouse's branch), search by number / warehouse / reason / notes, Excel
 * export. A row opens the adjustment.
 */
export function StockAdjustmentsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: warehouses } = useWarehouses();
  const { data: reasons } = useAdjustmentReasons();
  const warehouseName = useMemo(() => new Map((warehouses ?? []).map((warehouse) => [warehouse.id, warehouse.name])), [warehouses]);
  const reasonName = useMemo(() => new Map((reasons ?? []).map((reason) => [reason.id, reason.name])), [reasons]);

  const columns = useMemo<ColumnDef<StockAdjustmentDto>[]>(
    () => [
      {
        id: 'number',
        header: t('inventory.adjustments.number'),
        cell: ({ row }) => (
          <Link className="font-medium text-primary hover:underline" to={`${ADJUSTMENTS_PATH}/${row.original.id}`} onClick={(e) => e.stopPropagation()}>
            {row.original.adjustmentNumber}
          </Link>
        ),
      },
      { id: 'warehouse', header: t('documents.warehouse'), cell: ({ row }) => warehouseName.get(row.original.warehouseId) ?? '—' },
      {
        id: 'reason',
        header: t('inventory.documents.reason'),
        cell: ({ row }) => (row.original.reasonId ? (reasonName.get(row.original.reasonId) ?? '—') : '—'),
      },
      { id: 'date', header: t('inventory.transfers.date'), cell: ({ row }) => <span className="tabular-nums">{row.original.adjustmentDate}</span> },
      {
        id: 'status',
        header: t('inventory.transfers.status'),
        cell: ({ row }) => (
          <Badge variant={ADJUSTMENT_STATUS_VARIANT[row.original.status]} dot>
            {t(`inventory.adjustments.statuses.${row.original.status}`)}
          </Badge>
        ),
      },
      {
        id: 'notes',
        header: t('documents.notes'),
        cell: ({ row }) => <span className="block max-w-64 truncate text-muted-foreground">{row.original.notes ?? ''}</span>,
      },
    ],
    [t, warehouseName, reasonName],
  );

  const newButton = (
    <Can permission={INV.movementsManage}>
      <Button onClick={() => navigate(`${ADJUSTMENTS_PATH}/new`)}>
        <Plus />
        {t('inventory.adjustments.new')}
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<StockAdjustmentDto, AdjustmentTab>
      title={t('inventory.adjustments.title')}
      description={t('inventory.adjustments.description')}
      newButton={newButton}
      path="/stock-adjustments"
      queryKey={STOCK_ADJUSTMENTS_KEY}
      tabs={TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`inventory.adjustments.statuses.${tab}`))}
      branchColumn={false}
      extraFilterKeys={FILTER_KEYS}
      extraQuery={(params) => ({ warehouseId: params.get('warehouse') ?? undefined })}
      toolbarExtra={({ params, update }) => (
        <SelectFilter
          value={params.get('warehouse')}
          onChange={(warehouse) => update({ warehouse })}
          options={warehouses ?? []}
          allLabel={t('inventory.documents.allWarehouses')}
          label={t('documents.warehouse')}
        />
      )}
      columns={columns}
      searchPlaceholder={t('inventory.adjustments.search')}
      onRowClick={(adjustment) => navigate(`${ADJUSTMENTS_PATH}/${adjustment.id}`)}
      empty={{ icon: <ClipboardEdit />, title: t('inventory.adjustments.empty'), description: t('inventory.adjustments.description') }}
      exportSpec={{
        fileName: 'stock-adjustments',
        header: [
          t('inventory.adjustments.number'),
          t('documents.warehouse'),
          t('inventory.documents.reason'),
          t('inventory.transfers.date'),
          t('inventory.transfers.status'),
          t('documents.notes'),
        ],
        row: (adjustment) => [
          adjustment.adjustmentNumber,
          warehouseName.get(adjustment.warehouseId) ?? '',
          adjustment.reasonId ? (reasonName.get(adjustment.reasonId) ?? '') : '',
          adjustment.adjustmentDate,
          t(`inventory.adjustments.statuses.${adjustment.status}`),
          adjustment.notes ?? '',
        ],
      }}
    />
  );
}
