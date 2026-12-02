import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate, formatDateTime } from '../../../../lib/format-date';
import type { ColumnDef, Row } from '@tanstack/react-table';
import type { StockMovementDto, StockMovementTypeDto } from '@erp-platform/contracts';
import { Badge, useHasAnyPermission } from '@erp-platform/ui';

import { STOCK_MOVEMENTS_KEY, type StockLevelFilters } from '../../api/stock/queries';
import { useLocationLookups } from '../../api/warehouses/queries';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatMoney, minorUnitsToDecimalString } from '../../../../lib/money';
import { INV } from '../../../../lib/permissions';
import { movementTypeLabel } from './stock-utils';
import { DocumentReference } from '../document-reference';

type MovementTab = 'all' | StockMovementTypeDto;
const TABS: readonly MovementTab[] = ['all', 'in', 'out', 'transfer_in', 'transfer_out', 'adjustment_increase', 'adjustment_decrease'];
const COST_COLUMNS = ['unitCost', 'resultingAverageCost'];

/**
 * The movements ledger — server-paged (gap #59): every movement newest first by business date, a tab per movement
 * type with counts, the stock page's item / warehouse / location filters plus date and branch, search by item name /
 * code / SKU / barcode or notes, Excel export of the filtered result.
 */
export function StockMovementsView({ filters }: { filters: StockLevelFilters }) {
  const { t } = useTranslation();
  const { warehouseById, locationById } = useLocationLookups();
  // Users without inventory.costs.view get no cost columns at all (the API already sends null).
  const showCost = useHasAnyPermission([INV.costsView]);
  const baseQuery = useMemo(
    () => ({ warehouseId: filters.warehouseId, locationId: filters.locationId, productVariantId: filters.productVariantId }),
    [filters.warehouseId, filters.locationId, filters.productVariantId],
  );
  const place = useCallback(
    (row: StockMovementDto) => `${warehouseById.get(row.warehouseId)?.name ?? '—'} / ${locationById.get(row.locationId)?.name ?? '—'}`,
    [warehouseById, locationById],
  );

  const columns = useMemo<ColumnDef<StockMovementDto>[]>(
    () => {
      const all: ColumnDef<StockMovementDto>[] = [
        {
          id: 'date',
          header: t('inventory.stock.date'),
          // The document's date; ties keep the order they were recorded in. The recording moment is the tooltip.
          cell: ({ row }: { row: Row<StockMovementDto> }) => (
            <span title={t('inventory.stock.recordedAt', { at: formatDateTime(row.original.createdAt) })}>
              <bdi dir="ltr">{formatDate(row.original.movementDate)}</bdi>
            </span>
          ),
        },
        { id: 'product', header: t('inventory.stock.product'), cell: ({ row }) => row.original.productName ?? '—' },
        { id: 'sku', header: t('inventory.products.sku'), cell: ({ row }) => row.original.sku ?? '—' },
        { id: 'location', header: t('inventory.stock.location'), cell: ({ row }) => place(row.original) },
        {
          id: 'type',
          header: t('inventory.stock.type'),
          cell: ({ row }: { row: Row<StockMovementDto> }) => (
            <Badge variant="secondary">{movementTypeLabel(t, row.original.movementType)}</Badge>
          ),
        },
        { id: 'quantity', header: t('inventory.stock.quantity'), cell: ({ row }) => <span className="tabular-nums">{row.original.quantity}</span> },
        {
          id: 'unitCost',
          header: t('inventory.stock.unitCost'),
          cell: ({ row }: { row: Row<StockMovementDto> }) =>
            row.original.unitCost ? formatMoney(row.original.unitCost.amountMinorUnits, row.original.unitCost.currency) : '—',
        },
        {
          id: 'resultingAverageCost',
          header: t('inventory.stock.resultingAverageCost'),
          cell: ({ row }: { row: Row<StockMovementDto> }) =>
            row.original.resultingAverageCost
              ? formatMoney(row.original.resultingAverageCost.amountMinorUnits, row.original.resultingAverageCost.currency)
              : '—',
        },
        {
          id: 'reference',
          header: t('inventory.stock.reference'),
          cell: ({ row }: { row: Row<StockMovementDto> }) =>
            row.original.referenceType ? <DocumentReference {...row.original} /> : '—',
        },
        {
          id: 'notes',
          header: t('inventory.stock.notes'),
          cell: ({ row }) => <span className="block max-w-64 truncate text-muted-foreground">{row.original.notes ?? '—'}</span>,
        },
      ];
      return showCost ? all : all.filter((column) => !COST_COLUMNS.includes(column.id ?? ''));
    },
    [t, place, showCost],
  );

  const header = [
    t('inventory.stock.date'),
    t('inventory.stock.product'),
    t('inventory.products.sku'),
    t('inventory.stock.location'),
    t('inventory.stock.type'),
    t('inventory.stock.quantity'),
    ...(showCost ? [t('inventory.stock.unitCost'), t('inventory.stock.resultingAverageCost')] : []),
    t('inventory.stock.reference'),
    t('inventory.stock.notes'),
  ];

  return (
    <ServerDocumentList<StockMovementDto, MovementTab>
      embedded
      title={t('inventory.stock.movements')}
      path="/stock/movements"
      queryKey={STOCK_MOVEMENTS_KEY}
      tabs={TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : movementTypeLabel(t, tab))}
      baseQuery={baseQuery}
      branchColumn={false}
      columns={columns}
      searchPlaceholder={t('inventory.stock.searchMovements')}
      exportSpec={{
        fileName: 'stock-movements',
        header,
        row: (row) => [
          row.movementDate,
          row.productName ?? '',
          row.sku ?? '',
          place(row),
          movementTypeLabel(t, row.movementType),
          row.quantity,
          ...(showCost
            ? [
                row.unitCost ? Number(minorUnitsToDecimalString(row.unitCost.amountMinorUnits)) : '',
                row.resultingAverageCost ? Number(minorUnitsToDecimalString(row.resultingAverageCost.amountMinorUnits)) : '',
              ]
            : []),
          row.referenceNumber ?? '',
          row.notes ?? '',
        ],
      }}
    />
  );
}
