import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FileText, MoreHorizontal, Plus } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { PurchaseInvoiceRegisterRowDto, PurchaseInvoiceStatusDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  DataTable,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@erp-platform/ui';

import {
  fetchPurchaseInvoiceRegisterPage,
  usePurchaseInvoiceRegisterPage,
  type PurchaseInvoiceRegisterPageFilters,
} from '../../api/purchase-invoices/queries';
import { PURCHASE_INVOICE_STATUS_VARIANT, purchaseInvoiceNumberLabel, purchaseInvoiceStatusLabelKey } from './purchase-invoice-status';
import { usePurchaseInvoiceActions } from './use-purchase-invoice-actions';
import { PURCH, PURCH_WRITE } from '../../../../lib/permissions';
import { useBranchColumn } from '../../../../components/list/branch-column';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { StatusTabs } from '../../../../components/list/status-tabs';
import {
  DateRangeFilter,
  EXPORT_MAX_ROWS,
  ExportButton,
  ListTotals,
  fetchAllPages,
  serverPaging,
  useServerListParams,
} from '../../../../components/list/server-list';
import { PartyFilter } from '../../../../components/list/server-document-list';
import { useBranches } from '../../../settings/queries';
import { formatDate } from '../../../../lib/format-date';
import { downloadXlsx } from '../../../../lib/xlsx';
import { minorUnitsToDecimalString } from '../../../../lib/money';

export const PURCHASE_INVOICES_PATH = '/purchases/purchase-invoices';

type StatusTab = 'all' | 'unpaid' | PurchaseInvoiceStatusDto;
const STATUS_TABS: readonly StatusTab[] = ['all', 'draft', 'posted', 'unpaid', 'cancelled'];
const ALL_BRANCHES = '__all__';
/** URL params that filter the list (a change goes back to page 1). */
const FILTER_KEYS = ['status', 'from', 'to', 'branch', 'party'] as const;

function isUnpaid(row: PurchaseInvoiceRegisterRowDto): boolean {
  return row.status === 'posted' && BigInt(row.outstandingMinorUnits) > 0n;
}

/**
 * فواتير الشراء — paged, filtered and totalled on the server (gap #83): every invoice, newest first, with supplier,
 * total and what is still owed; status tabs with counts, date and branch filters, number / supplier search, totals of
 * the whole result and an Excel export of it. A row opens the invoice.
 */
export function PurchaseInvoicesTab() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useServerListParams(FILTER_KEYS);
  const { params, update } = list;
  const rawStatus = params.get('status') as StatusTab | null;
  const status: StatusTab = rawStatus && STATUS_TABS.includes(rawStatus) ? rawStatus : 'all';
  const branchFilter = params.get('branch') ?? ALL_BRANCHES;
  const filters = useMemo<PurchaseInvoiceRegisterPageFilters>(
    () => ({
      status: status === 'all' || status === 'unpaid' ? undefined : status,
      openOnly: status === 'unpaid' ? true : undefined,
      fromDate: params.get('from') ?? undefined,
      toDate: params.get('to') ?? undefined,
      branchId: branchFilter !== ALL_BRANCHES ? branchFilter : undefined,
      supplierId: params.get('party') ?? undefined,
      q: list.committedSearch || undefined,
    }),
    [params, status, branchFilter, list.committedSearch],
  );
  const { data: page, isLoading } = usePurchaseInvoiceRegisterPage(filters, { limit: list.pageSize, offset: list.offset });
  const actions = usePurchaseInvoiceActions();
  const { data: branches = [] } = useBranches();
  const branch = useBranchColumn<PurchaseInvoiceRegisterRowDto>();
  const rows = page?.items ?? [];
  const counts: Record<StatusTab, number> = page?.statusCounts ?? { all: 0, draft: 0, posted: 0, unpaid: 0, cancelled: 0 };
  const [exporting, setExporting] = useState(false);

  async function exportAll() {
    setExporting(true);
    try {
      const { rows: all, truncated } = await fetchAllPages((limit, offset) => fetchPurchaseInvoiceRegisterPage(filters, limit, offset));
      downloadXlsx(
        'purchase-invoices',
        [
          t('purchases.purchaseInvoices.invoiceNumber'),
          t('purchases.purchaseInvoices.supplierInvoiceNumber'),
          t('purchases.purchaseInvoices.supplier'),
          t('purchases.purchaseInvoices.invoiceDate'),
          t('purchases.purchaseInvoices.dueDate'),
          t('purchases.purchaseInvoices.totalAmount'),
          t('purchases.purchaseInvoices.outstandingAmount'),
          t('common.status'),
        ],
        all.map((row) => [
          row.invoiceNumber,
          row.supplierInvoiceNumber ?? '',
          row.supplierName,
          row.invoiceDate ?? '',
          row.dueDate ?? '',
          Number(minorUnitsToDecimalString(row.totalMinorUnits)),
          Number(minorUnitsToDecimalString(row.outstandingMinorUnits)),
          t(purchaseInvoiceStatusLabelKey(row.status)),
        ]),
      );
      if (truncated) toast.warning(t('list.export.truncated', { count: EXPORT_MAX_ROWS }));
    } catch {
      toast.error(t('list.export.error'));
    } finally {
      setExporting(false);
    }
  }

  const columns = useMemo<ColumnDef<PurchaseInvoiceRegisterRowDto>[]>(
    () => [
      {
        accessorKey: 'invoiceNumber',
        header: t('purchases.purchaseInvoices.invoiceNumber'),
        cell: ({ row }) => (
          <span className="flex flex-col">
            <span className="font-semibold tabular-nums">{purchaseInvoiceNumberLabel(row.original.invoiceNumber, t)}</span>
            {row.original.supplierInvoiceNumber ? (
              <span className="text-xs text-muted-foreground tabular-nums">{row.original.supplierInvoiceNumber}</span>
            ) : null}
          </span>
        ),
      },
      {
        id: 'invoiceDate',
        header: t('purchases.purchaseInvoices.invoiceDate'),
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.invoiceDate)}</span>,
      },
      {
        id: 'supplier',
        header: t('purchases.purchaseInvoices.supplier'),
        cell: ({ row }) => <span className="font-medium">{row.original.supplierName}</span>,
      },
      {
        id: 'dueDate',
        header: t('purchases.purchaseInvoices.dueDate'),
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums text-secondary-foreground">{formatDate(row.original.dueDate)}</span>
            {row.original.overdueDays > 0 ? (
              <Badge variant="danger">{t('sales.salesInvoices.overdueDays', { days: row.original.overdueDays })}</Badge>
            ) : null}
          </span>
        ),
      },
      {
        id: 'total',
        header: () => <div className={AMOUNT_CELL}>{t('purchases.purchaseInvoices.totalAmount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.totalMinorUnits} currency={row.original.currency} />
          </div>
        ),
      },
      {
        id: 'outstanding',
        header: () => <div className={AMOUNT_CELL}>{t('purchases.purchaseInvoices.outstandingAmount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            {row.original.status === 'posted' ? (
              <Amount value={row.original.outstandingMinorUnits} currency={row.original.currency} zeroAsDash />
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={PURCHASE_INVOICE_STATUS_VARIANT[row.original.status]} dot>
            {t(purchaseInvoiceStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => {
          const invoice = row.original;
          return (
            // Stop clicks (also from the portalled menu) from reaching the row's onClick.
            <div className="flex justify-end" onClick={(event) => event.stopPropagation()}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label={t('common.actions')}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => navigate(`${PURCHASE_INVOICES_PATH}/${invoice.id}`)}>
                    {t('documents.open')}
                  </DropdownMenuItem>
                  <Can permission={PURCH.create}>
                    {isUnpaid(invoice) ? (
                      <DropdownMenuItem
                        onSelect={() => navigate(`/purchases/supplier-payments/new?supplierId=${invoice.supplierId}&invoiceId=${invoice.id}`)}
                      >
                        {t('purchases.purchaseInvoices.pay')}
                      </DropdownMenuItem>
                    ) : null}
                  </Can>
                  <Can permission={PURCH_WRITE}>
                    {invoice.status === 'draft' ? (
                      <>
                        <DropdownMenuItem onSelect={() => void actions.post(invoice.id)}>
                          {t('purchases.purchaseInvoices.post')}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void actions.cancel(invoice.id)}>
                          {t('purchases.purchaseInvoices.cancel')}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    {invoice.status === 'draft' || invoice.status === 'cancelled' ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-danger focus:bg-danger-soft focus:text-danger"
                          onSelect={() => void actions.remove(invoice.id)}
                        >
                          {t('common.delete')}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </Can>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    ],
    [t, navigate, actions],
  );

  const newButton = (
    <Can permission={PURCH.create}>
      <Button asChild>
        <Link to={`${PURCHASE_INVOICES_PATH}/new`}>
          <Plus />
          {t('purchases.purchaseInvoices.newInvoice')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <ListTotals
          totals={page?.totals ?? []}
          countLabel={(count) => t('purchases.purchaseInvoices.resultCount', { count })}
          outstandingLabel={t('purchases.purchaseInvoices.outstandingAmount')}
        />
        <ExportButton onClick={() => void exportAll()} busy={exporting} disabled={!page?.total} />
      </div>
      <DataTable
        columns={[...columns.slice(0, 2), ...branch.columns, ...columns.slice(2)]}
        data={rows}
        isLoading={isLoading}
        server={serverPaging(list, page?.total ?? 0)}
        onRowClick={(invoice) => navigate(`${PURCHASE_INVOICES_PATH}/${invoice.id}`)}
        searchPlaceholder={t('purchases.purchaseInvoices.search')}
        emptyState={
          status === 'all' && !list.committedSearch && !params.get('from') ? (
            <EmptyState
              icon={<FileText />}
              title={t('purchases.purchaseInvoices.emptyTitle')}
              description={t('purchases.purchaseInvoices.emptyDescription')}
              action={newButton}
            />
          ) : undefined
        }
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            {branches.length > 1 ? (
              <Select value={branchFilter} onValueChange={(value) => update({ branch: value === ALL_BRANCHES ? null : value })}>
                <SelectTrigger className="h-9 w-44" aria-label={t('branches.label')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_BRANCHES}>{t('branches.all')}</SelectItem>
                  {branches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <PartyFilter kind="supplierId" value={params.get('party')} onChange={(id) => update({ party: id })} />
            <DateRangeFilter from={params.get('from')} to={params.get('to')} onChange={(from, to) => update({ from, to })} />
            <StatusTabs
              tabs={STATUS_TABS}
              value={status}
              onChange={(tab) => update({ status: tab === 'all' ? null : tab })}
              label={(tab) =>
                tab === 'all'
                  ? t('documents.all')
                  : tab === 'unpaid'
                    ? t('purchases.purchaseInvoices.unpaid')
                    : t(purchaseInvoiceStatusLabelKey(tab))
              }
              counts={counts}
            />
          </div>
        }
      />
    </div>
  );
}
