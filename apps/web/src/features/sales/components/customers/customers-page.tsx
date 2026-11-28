import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { CustomerDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { Plus, Upload, Users } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { SALES } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'active', 'inactive'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/**
 * العملاء — server-paged (gap #59): by name, 50 a page, active / inactive tabs with counts, search by name / code /
 * phone / tax number, each customer's balance (computed for the page's customers only), Excel export. A row opens
 * the customer's page.
 */
export function CustomersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const columns = useMemo<ColumnDef<CustomerDto>[]>(
    () => [
      {
        accessorKey: 'code',
        header: t('sales.customers.code'),
        cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{row.original.code}</span>,
      },
      {
        accessorKey: 'name',
        header: t('sales.customers.name'),
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
      },
      {
        id: 'phone',
        header: t('sales.customers.phone'),
        cell: ({ row }) =>
          row.original.phone ? <span dir="ltr">{row.original.phone}</span> : <span className="text-muted-foreground">—</span>,
      },
      {
        id: 'salesRep',
        header: t('salesReps.field'),
        cell: ({ row }) => row.original.salesRepName ?? <span className="text-muted-foreground">—</span>,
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
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to="/sales/customers/new">
          <Plus className="me-1 h-4 w-4" />
          {t('sales.customers.newCustomer')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<CustomerDto, StatusTab>
      title={t('sales.tabs.customers')}
      description={t('sales.customers.subtitle')}
      newButton={newButton}
      headerActions={
        <Can permission={SALES.create}>
          <Button variant="outline" asChild>
            <Link to="/sales/customers/import">
              <Upload className="me-1 h-4 w-4" />
              {t('sales.customerImport.button')}
            </Link>
          </Button>
        </Can>
      }
      path="/customers"
      queryKey={['customers']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : tab === 'active' ? t('common.active') : t('common.inactive'))}
      branches={false}
      dates={false}
      columns={columns}
      searchPlaceholder={t('sales.customers.search')}
      onRowClick={(customer) => navigate(`/sales/customers/${customer.id}`)}
      empty={{ icon: <Users />, title: t('sales.tabs.customers'), description: t('sales.customers.subtitle') }}
      exportSpec={{
        fileName: 'customers',
        header: [
          t('sales.customers.code'),
          t('sales.customers.name'),
          t('sales.customers.phone'),
          t('salesReps.field'),
          t('statements.balances.balance'),
          t('common.status'),
        ],
        row: (row) => [
          row.code,
          row.name,
          row.phone ?? '',
          row.salesRepName ?? '',
          row.balanceMinorUnits !== undefined ? Number(minorUnitsToDecimalString(row.balanceMinorUnits)) : null,
          row.isActive ? t('common.active') : t('common.inactive'),
        ],
      }}
    />
  );
}
