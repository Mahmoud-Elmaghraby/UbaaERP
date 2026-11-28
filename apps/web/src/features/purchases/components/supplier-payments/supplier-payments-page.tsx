import { useMemo } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { SupplierPaymentDto, SupplierPaymentStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can } from '@erp-platform/ui';
import { Plus, Wallet } from 'lucide-react';

import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { SUPPLIER_PAYMENT_STATUS_VARIANT, SUPPLIER_PAYMENTS_PATH, supplierPaymentStatusLabelKey } from './supplier-payment-status';
import { PURCH } from '../../../../lib/permissions';

const STATUS_TABS = ['all', 'draft', 'posted', 'voided', 'cancelled'] as const;
type StatusTab = (typeof STATUS_TABS)[number];

/**
 * المدفوعات للموردين — server-paged (gap #59): status tabs with counts, date / branch filters, search by number,
 * reference, cheque number or supplier, totals of the whole result, export.
 */
export function SupplierPaymentsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const columns = useMemo<ColumnDef<SupplierPaymentDto>[]>(
    () => [
      {
        accessorKey: 'paymentNumber',
        header: t('purchases.supplierPayments.paymentNumber'),
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.paymentNumber}</span>,
      },
      {
        id: 'paymentDate',
        header: t('purchases.supplierPayments.paymentDate'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.paymentDate ?? row.original.createdAt)}</span>,
      },
      { id: 'supplier', header: t('purchases.supplierPayments.supplier'), cell: ({ row }) => row.original.supplierName ?? '—' },
      {
        id: 'paymentMethod',
        header: t('purchases.supplierPayments.paymentMethod'),
        cell: ({ row }) => t(`purchases.supplierPayments.paymentMethodValue.${row.original.paymentMethod}`),
      },
      {
        id: 'amount',
        header: () => <div className="text-end">{t('purchases.supplierPayments.amount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.amount.amountMinorUnits} currency={row.original.amount.currency} />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={SUPPLIER_PAYMENT_STATUS_VARIANT[row.original.status]} dot>
            {t(supplierPaymentStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${SUPPLIER_PAYMENTS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('purchases.supplierPayments.newPayment')}
        </Link>
      </Button>
    </Can>
  );

  // Old links opened a payment as ?view=<id>.
  const legacyView = params.get('view');
  if (legacyView) return <Navigate to={`${SUPPLIER_PAYMENTS_PATH}/${legacyView}`} replace />;

  return (
    <ServerDocumentList<SupplierPaymentDto, StatusTab>
      title={t('purchases.tabs.supplierPayments')}
      description={t('purchases.supplierPayments.subtitle')}
      newButton={newButton}
      path="/supplier-payments"
      queryKey={['supplier-payments']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('documents.all') : t(supplierPaymentStatusLabelKey(tab as SupplierPaymentStatusDto)))}
      partyKey="supplierId"
      columns={columns}
      searchPlaceholder={t('purchases.supplierPayments.search')}
      onRowClick={(row) => navigate(`${SUPPLIER_PAYMENTS_PATH}/${row.id}`)}
      empty={{ icon: <Wallet />, title: t('purchases.tabs.supplierPayments'), description: t('purchases.supplierPayments.subtitle') }}
      totals={{ count: (count) => t('list.count', { count }) }}
      exportSpec={{
        fileName: 'supplier-payments',
        header: [t('purchases.supplierPayments.paymentNumber'), t('purchases.supplierPayments.paymentDate'), t('purchases.supplierPayments.supplier'), t('purchases.supplierPayments.paymentMethod'), t('purchases.supplierPayments.amount'), t('common.status')],
        row: (row) => [
          row.paymentNumber,
          row.paymentDate ?? '',
          row.supplierName ?? '',
          t(`purchases.supplierPayments.paymentMethodValue.${row.paymentMethod}`),
          Number(minorUnitsToDecimalString(row.amount.amountMinorUnits)),
          t(supplierPaymentStatusLabelKey(row.status)),
        ],
      }}
    />
  );
}
