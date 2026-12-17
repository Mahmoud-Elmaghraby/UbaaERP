import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { PaymentReceivedRegisterRowDto, PaymentReceivedStatusDto } from '@erp-platform/contracts';
import { Badge, Button, Can, useHasFeature } from '@erp-platform/ui';
import { Plus, Wallet } from 'lucide-react';

import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { formatDate } from '../../../../lib/format-date';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import {
  PAYMENT_RECEIVED_STATUS_VARIANT,
  PAYMENTS_RECEIVED_PATH,
  paymentReceivedStatusLabelKey,
} from './payment-received-status';
import { SALES } from '../../../../lib/permissions';
import { SelectFilter } from '../../../../components/list/select-filter';
import { FEATURE_KEYS } from '../../../../lib/feature-keys';
import { useSalesReps } from '../../api/sales-reps/queries';

/** Gap #95: the collector filter (?collector=<rep id> or 'none'). */
const COLLECTOR_FILTER_KEYS = ['collector'] as const;
const NO_COLLECTOR = 'none';

type StatusTab = 'all' | 'unallocated' | PaymentReceivedStatusDto;
const STATUS_TABS: readonly StatusTab[] = ['all', 'draft', 'posted', 'unallocated', 'bounced', 'voided', 'cancelled'];

function noOpenAmount(row: PaymentReceivedRegisterRowDto): boolean {
  return row.status === 'cancelled' || row.status === 'bounced' || row.status === 'voided';
}

/**
 * المقبوضات — server-paged (gap #59): status tabs with counts ("unallocated" = posted with money not yet applied),
 * date / branch filters, search by number, reference, cheque number or customer, totals of the whole result
 * (amount and unallocated), Excel export. A row opens the receipt.
 */
export function PaymentsReceivedPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const repsEnabled = useHasFeature(FEATURE_KEYS.SALES_REPS);
  const { data: reps } = useSalesReps();
  const collectorOptions = useMemo(
    () => [{ id: NO_COLLECTOR, name: t('sales.paymentsReceived.noCollector') }, ...(reps ?? []).map((rep) => ({ id: rep.id, name: rep.name }))],
    [reps, t],
  );

  const columns = useMemo<ColumnDef<PaymentReceivedRegisterRowDto>[]>(
    () => [
      {
        accessorKey: 'paymentNumber',
        header: t('sales.paymentsReceived.paymentNumber'),
        cell: ({ row }) => <span className="font-semibold tabular-nums">{row.original.paymentNumber}</span>,
      },
      {
        id: 'paymentDate',
        header: t('sales.paymentsReceived.paymentDate'),
        cell: ({ row }) => (
          <span className="tabular-nums">{formatDate(row.original.paymentDate ?? row.original.createdAt)}</span>
        ),
      },
      {
        id: 'customer',
        header: t('sales.paymentsReceived.customer'),
        cell: ({ row }) => <span className="font-medium">{row.original.customerName}</span>,
      },
      ...(repsEnabled
        ? [
            {
              id: 'collector',
              header: t('sales.paymentsReceived.collector'),
              cell: ({ row }: { row: { original: PaymentReceivedRegisterRowDto } }) => (
                <span className="text-secondary-foreground">{row.original.collectedByRepName ?? '—'}</span>
              ),
            } satisfies ColumnDef<PaymentReceivedRegisterRowDto>,
          ]
        : []),
      {
        id: 'method',
        header: t('sales.paymentsReceived.paymentMethod'),
        cell: ({ row }) => (
          <span className="text-secondary-foreground">{t(`sales.paymentsReceived.paymentMethodValue.${row.original.paymentMethod}`)}</span>
        ),
      },
      {
        id: 'amount',
        header: () => <div className={AMOUNT_CELL}>{t('sales.paymentsReceived.amount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.amountMinorUnits} currency={row.original.currency} />
          </div>
        ),
      },
      {
        id: 'unallocated',
        header: () => <div className={AMOUNT_CELL}>{t('sales.paymentsReceived.unallocatedAmount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            {noOpenAmount(row.original) ? (
              <span className="text-muted-foreground">—</span>
            ) : (
              <Amount value={row.original.unallocatedMinorUnits} currency={row.original.currency} zeroAsDash />
            )}
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={PAYMENT_RECEIVED_STATUS_VARIANT[row.original.status]} dot>
            {t(paymentReceivedStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
    ],
    [t, repsEnabled],
  );

  const newButton = (
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${PAYMENTS_RECEIVED_PATH}/new`}>
          <Plus />
          {t('sales.paymentsReceived.newPayment')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<PaymentReceivedRegisterRowDto, StatusTab>
      title={t('sales.tabs.paymentsReceived')}
      description={t('sales.paymentsReceived.subtitle')}
      newButton={newButton}
      path="/payments-received/register"
      queryKey={['payments-received']}
      tabs={STATUS_TABS}
      tabLabel={(tab) =>
        tab === 'all'
          ? t('documents.all')
          : tab === 'unallocated'
            ? t('sales.paymentsReceived.unallocatedTab')
            : t(paymentReceivedStatusLabelKey(tab))
      }
      partyKey="customerId"
      extraFilterKeys={repsEnabled ? COLLECTOR_FILTER_KEYS : undefined}
      extraQuery={repsEnabled ? (params) => ({ salesRepId: params.get('collector') ?? undefined }) : undefined}
      toolbarExtra={
        repsEnabled
          ? ({ params, update }) => (
              <SelectFilter
                value={params.get('collector')}
                onChange={(collector) => update({ collector })}
                options={collectorOptions}
                allLabel={t('sales.paymentsReceived.allCollectors')}
                label={t('sales.paymentsReceived.collector')}
                className="w-48"
              />
            )
          : undefined
      }
      columns={columns}
      searchPlaceholder={t('sales.paymentsReceived.search')}
      onRowClick={(payment) => navigate(`${PAYMENTS_RECEIVED_PATH}/${payment.id}`)}
      empty={{ icon: <Wallet />, title: t('sales.paymentsReceived.emptyTitle'), description: t('sales.paymentsReceived.subtitle') }}
      totals={{ count: (count) => t('list.count', { count }), outstanding: t('sales.paymentsReceived.unallocatedAmount') }}
      exportSpec={{
        fileName: 'payments-received',
        header: [
          t('sales.paymentsReceived.paymentNumber'),
          t('sales.paymentsReceived.paymentDate'),
          t('sales.paymentsReceived.customer'),
          t('sales.paymentsReceived.collector'),
          t('sales.paymentsReceived.paymentMethod'),
          t('sales.paymentsReceived.amount'),
          t('sales.paymentsReceived.unallocatedAmount'),
          t('common.status'),
        ],
        row: (row) => [
          row.paymentNumber,
          row.paymentDate ?? formatDate(row.createdAt),
          row.customerName,
          row.collectedByRepName ?? '',
          t(`sales.paymentsReceived.paymentMethodValue.${row.paymentMethod}`),
          Number(minorUnitsToDecimalString(row.amountMinorUnits)),
          noOpenAmount(row) ? null : Number(minorUnitsToDecimalString(row.unallocatedMinorUnits)),
          t(paymentReceivedStatusLabelKey(row.status)),
        ],
      }}
    />
  );
}
