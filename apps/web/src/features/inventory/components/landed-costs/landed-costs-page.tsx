import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { LandedCostAllocationMethodDto, LandedCostDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { PackagePlus, Plus } from 'lucide-react';

import { LANDED_COSTS_KEY } from '../../api/landed-costs/queries';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { INV } from '../../../../lib/permissions';
import { LANDED_COSTS_PATH } from './landed-cost-paths';

type LandedCostTab = 'all' | LandedCostAllocationMethodDto;
const TABS: readonly LandedCostTab[] = ['all', 'by_value', 'by_quantity'];

/**
 * التكاليف الإضافية (Landed costs) — freight, customs… spread over received stock; server-paged (gap #59): a tab per
 * allocation method with counts, date filter, search by reference / notes, cost totals of the whole result, Excel
 * export. A row opens its allocations.
 */
export function LandedCostsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const methodLabel = (method: LandedCostAllocationMethodDto) =>
    method === 'by_quantity' ? t('inventory.landedCosts.byQuantity') : t('inventory.landedCosts.byValue');
  const reference = (row: LandedCostDto) => (row.referenceType ? `${row.referenceType} ${row.referenceId ?? ''}`.trim() : '');

  const columns = useMemo<ColumnDef<LandedCostDto>[]>(
    () => [
      {
        id: 'date',
        header: t('inventory.landedCosts.date'),
        cell: ({ row }) => (
          <span className="tabular-nums">
            {formatDate(row.original.createdAt)}
            {row.original.voided ? (
              <Badge variant="destructive" className="ms-2">
                {t('inventory.landedCosts.voidedBadge')}
              </Badge>
            ) : null}
          </span>
        ),
      },
      {
        id: 'allocationMethod',
        header: t('inventory.landedCosts.allocationMethod'),
        cell: ({ row }) => (
          <Badge variant="neutral">
            {row.original.allocationMethod === 'by_quantity' ? t('inventory.landedCosts.byQuantity') : t('inventory.landedCosts.byValue')}
          </Badge>
        ),
      },
      {
        id: 'allocationsCount',
        header: t('inventory.landedCosts.allocations'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.allocations.length}</span>,
      },
      {
        id: 'reference',
        header: t('inventory.landedCosts.reference'),
        cell: ({ row }) =>
          row.original.referenceType ? `${row.original.referenceType} ${row.original.referenceId ?? ''}`.trim() : <span className="text-muted-foreground">—</span>,
      },
      {
        id: 'notes',
        header: t('inventory.stock.notes'),
        cell: ({ row }) => <span className="line-clamp-1">{row.original.notes || '—'}</span>,
      },
      {
        id: 'totalCost',
        header: () => <div className="text-end">{t('inventory.landedCosts.totalCost')}</div>,
        cell: ({ row }) => (
          <div className={`${AMOUNT_CELL} font-medium`}>
            <Amount value={row.original.totalCost.amountMinorUnits} hideCurrency />
          </div>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={INV.landedCostsManage}>
      <Button onClick={() => navigate(`${LANDED_COSTS_PATH}/new`)}>
        <Plus className="me-1 h-4 w-4" />
        {t('inventory.landedCosts.apply')}
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<LandedCostDto, LandedCostTab>
      title={t('inventory.tabs.landedCosts')}
      description={t('inventory.landedCosts.subtitle')}
      newButton={newButton}
      path="/landed-costs"
      queryKey={LANDED_COSTS_KEY}
      tabs={TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : methodLabel(tab))}
      branches={false}
      columns={columns}
      searchPlaceholder={t('inventory.landedCosts.search')}
      onRowClick={(row) => navigate(`${LANDED_COSTS_PATH}/${row.id}`)}
      empty={{ icon: <PackagePlus />, title: t('inventory.landedCosts.empty'), description: t('inventory.landedCosts.applyHint') }}
      totals={{ count: (count) => t('list.count', { count }) }}
      exportSpec={{
        fileName: 'landed-costs',
        header: [
          t('inventory.landedCosts.date'),
          t('inventory.landedCosts.allocationMethod'),
          t('inventory.landedCosts.allocations'),
          t('inventory.landedCosts.reference'),
          t('inventory.stock.notes'),
          t('inventory.landedCosts.totalCost'),
        ],
        row: (row) => [
          formatDate(row.createdAt),
          methodLabel(row.allocationMethod),
          row.allocations.length,
          reference(row),
          row.notes ?? '',
          Number(minorUnitsToDecimalString(row.totalCost.amountMinorUnits)),
        ],
      }}
    />
  );
}
