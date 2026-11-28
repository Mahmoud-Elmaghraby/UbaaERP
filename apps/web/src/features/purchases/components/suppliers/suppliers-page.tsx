import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { SupplierDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { Plus, Truck } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { SUPPLIERS_PATH } from './supplier-paths';
import { PURCH } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'active', 'inactive'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/**
 * الموردين — server-paged (gap #59): by name, active / inactive tabs with counts, search by name / code / phone /
 * tax number, each supplier's balance (computed for the page's suppliers only), export.
 */
export function SuppliersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<SupplierDto>[]>(
    () => [
      {
        accessorKey: 'code',
        header: t('purchases.suppliers.code'),
        cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{row.original.code}</span>,
      },
      {
        accessorKey: 'name',
        header: t('purchases.suppliers.name'),
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
      },
      {
        id: 'phone',
        header: t('purchases.suppliers.phone'),
        cell: ({ row }) => (row.original.phone ? <span dir="ltr">{row.original.phone}</span> : <span className="text-muted-foreground">—</span>),
      },
      {
        id: 'balance',
        header: () => <div className="text-end">{t('statements.balances.balance')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.balanceMinorUnits} currency={row.original.defaultCurrency} zeroAsDash />
          </div>
        ),
      },
      {
        id: 'isActive',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={row.original.isActive ? 'success' : 'neutral'} dot>
            {row.original.isActive ? t('common.active') : t('common.inactive')}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${SUPPLIERS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.suppliers.newSupplier')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<SupplierDto, StatusTab>
      title={t('purchases.tabs.suppliers')}
      description={t('purchases.suppliers.subtitle')}
      newButton={newButton}
      path="/suppliers"
      queryKey={['suppliers']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : tab === 'active' ? t('common.active') : t('common.inactive'))}
      branches={false}
      dates={false}
      columns={columns}
      searchPlaceholder={t('purchases.suppliers.search')}
      onRowClick={(supplier) => navigate(`${SUPPLIERS_PATH}/${supplier.id}`)}
      empty={{ icon: <Truck />, title: t('purchases.tabs.suppliers'), description: t('purchases.suppliers.subtitle') }}
      exportSpec={{
        fileName: 'suppliers',
        header: [t('purchases.suppliers.code'), t('purchases.suppliers.name'), t('purchases.suppliers.phone'), t('statements.balances.balance'), t('common.status')],
        row: (row) => [
          row.code,
          row.name,
          row.phone ?? '',
          row.balanceMinorUnits !== undefined ? Number(minorUnitsToDecimalString(row.balanceMinorUnits)) : null,
          row.isActive ? t('common.active') : t('common.inactive'),
        ],
      }}
    />
  );
}
