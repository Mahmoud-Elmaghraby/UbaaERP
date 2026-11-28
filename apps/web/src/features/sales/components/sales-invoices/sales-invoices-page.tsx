import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ColumnDef } from "@tanstack/react-table";
import type {
  SalesInvoiceRegisterRowDto,
  SalesInvoiceStatusDto,
} from "@erp-platform/contracts";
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
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@erp-platform/ui";
import { FileText, MoreHorizontal, Plus } from "lucide-react";

import {
  fetchSalesInvoiceRegisterPage,
  useSalesInvoiceRegisterPage,
  type InvoiceRegisterPageFilters,
} from "../../api/sales-invoices/queries";
import { useSalesReps } from "../../api/sales-reps/queries";
import { Amount, AMOUNT_CELL } from "../../../../components/amount";
import { StatusTabs } from "../../../../components/list/status-tabs";
import { formatDate } from "../../../../lib/format-date";
import {
  SALES_INVOICE_STATUS_VARIANT,
  SALES_INVOICES_PATH,
  salesInvoiceStatusLabelKey,
} from "./sales-invoice-status";
import { useSalesInvoiceActions } from "./use-sales-invoice-actions";
import { SALES } from '../../../../lib/permissions';
import { useBranchColumn } from "../../../../components/list/branch-column";
import {
  DateRangeFilter,
  EXPORT_MAX_ROWS,
  ExportButton,
  ListTotals,
  fetchAllPages,
  serverPaging,
  useServerListParams,
} from "../../../../components/list/server-list";
import { PartyFilter } from "../../../../components/list/server-document-list";
import { useBranches } from "../../../settings/queries";
import { downloadXlsx } from "../../../../lib/xlsx";
import { minorUnitsToDecimalString } from "../../../../lib/money";

type StatusTab = "all" | "unpaid" | SalesInvoiceStatusDto;
const STATUS_TABS: readonly StatusTab[] = [
  "all",
  "draft",
  "posted",
  "unpaid",
  "cancelled",
];
const ALL_REPS = "__all__";
const NO_REP = "__none__";
const ALL_BRANCHES = "__all__";
/** URL params that filter the list (a change goes back to page 1). */
const FILTER_KEYS = ["status", "from", "to", "rep", "branch", "party"] as const;

function isUnpaid(row: SalesInvoiceRegisterRowDto): boolean {
  return row.status === "posted" && BigInt(row.outstandingMinorUnits) > 0n;
}

/**
 * فواتير البيع — paged, filtered and totalled on the server (gap #83): every invoice, newest first, 50 a page;
 * status tabs with counts, date, branch and rep filters, number / customer search, totals of the whole result and
 * an Excel export of it. A row opens the invoice.
 */
export function SalesInvoicesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useServerListParams(FILTER_KEYS);
  const { params, update } = list;
  const rawStatus = params.get("status") as StatusTab | null;
  const status: StatusTab =
    rawStatus && STATUS_TABS.includes(rawStatus) ? rawStatus : "all";
  const repFilter = params.get("rep") ?? ALL_REPS;
  const branchFilter = params.get("branch") ?? ALL_BRANCHES;
  const filters = useMemo<InvoiceRegisterPageFilters>(
    () => ({
      status: status === "all" || status === "unpaid" ? undefined : status,
      openOnly: status === "unpaid" ? true : undefined,
      fromDate: params.get("from") ?? undefined,
      toDate: params.get("to") ?? undefined,
      salesRepId: repFilter !== ALL_REPS && repFilter !== NO_REP ? repFilter : undefined,
      withoutRep: repFilter === NO_REP ? true : undefined,
      branchId: branchFilter !== ALL_BRANCHES ? branchFilter : undefined,
      customerId: params.get("party") ?? undefined,
      q: list.committedSearch || undefined,
    }),
    [params, status, repFilter, branchFilter, list.committedSearch],
  );
  const { data: page, isLoading } = useSalesInvoiceRegisterPage(filters, { limit: list.pageSize, offset: list.offset });
  const actions = useSalesInvoiceActions();
  const { data: reps } = useSalesReps();
  const { data: branches = [] } = useBranches();
  const rows = page?.items ?? [];
  const counts: Record<StatusTab, number> = page?.statusCounts ?? { all: 0, draft: 0, posted: 0, unpaid: 0, cancelled: 0 };
  const [exporting, setExporting] = useState(false);

  async function exportAll() {
    setExporting(true);
    try {
      const { rows: all, truncated } = await fetchAllPages((limit, offset) => fetchSalesInvoiceRegisterPage(filters, limit, offset));
      downloadXlsx(
        "sales-invoices",
        [
          t("sales.salesInvoices.invoiceNumber"),
          t("sales.salesInvoices.invoiceDate"),
          t("sales.salesInvoices.customer"),
          t("salesReps.field"),
          t("sales.salesInvoices.dueDate"),
          t("sales.salesInvoices.totalAmount"),
          t("sales.salesInvoices.outstanding"),
          t("common.status"),
        ],
        all.map((row) => [
          row.invoiceNumber,
          row.invoiceDate ?? "",
          row.customerName,
          row.salesRepName ?? "",
          row.dueDate ?? "",
          Number(minorUnitsToDecimalString(row.totalMinorUnits)),
          Number(minorUnitsToDecimalString(row.outstandingMinorUnits)),
          t(salesInvoiceStatusLabelKey(row.status)),
        ]),
      );
      if (truncated) toast.warning(t("list.export.truncated", { count: EXPORT_MAX_ROWS }));
    } catch {
      toast.error(t("list.export.error"));
    } finally {
      setExporting(false);
    }
  }

  const branch = useBranchColumn<SalesInvoiceRegisterRowDto>();
  const columns = useMemo<ColumnDef<SalesInvoiceRegisterRowDto>[]>(
    () => [
      {
        accessorKey: "invoiceNumber",
        header: t("sales.salesInvoices.invoiceNumber"),
        cell: ({ row }) => (
          <span className="font-semibold tabular-nums">
            {row.original.invoiceNumber}
          </span>
        ),
      },
      {
        id: "invoiceDate",
        header: t("sales.salesInvoices.invoiceDate"),
        accessorFn: (row) => row.invoiceDate ?? "",
        cell: ({ row }) => (
          <span className="tabular-nums">
            {formatDate(row.original.invoiceDate)}
          </span>
        ),
      },
      {
        accessorKey: "customerName",
        header: t("sales.salesInvoices.customer"),
        cell: ({ row }) => (
          <span className="font-medium">{row.original.customerName}</span>
        ),
      },
      {
        id: "salesRep",
        header: t("salesReps.field"),
        accessorFn: (row) => row.salesRepName ?? "",
        cell: ({ row }) =>
          row.original.salesRepName ? (
            <span className="text-secondary-foreground">
              {row.original.salesRepName}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "dueDate",
        header: t("sales.salesInvoices.dueDate"),
        accessorFn: (row) => row.dueDate ?? "",
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums text-secondary-foreground">
              {formatDate(row.original.dueDate)}
            </span>
            {row.original.overdueDays > 0 ? (
              <Badge variant="danger">
                {t("sales.salesInvoices.overdueDays", {
                  days: row.original.overdueDays,
                })}
              </Badge>
            ) : null}
          </span>
        ),
      },
      {
        id: "total",
        header: () => (
          <div className={AMOUNT_CELL}>
            {t("sales.salesInvoices.totalAmount")}
          </div>
        ),
        accessorFn: (row) => Number(row.totalMinorUnits),
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount
              value={row.original.totalMinorUnits}
              currency={row.original.currency}
            />
          </div>
        ),
      },
      {
        id: "outstanding",
        header: () => (
          <div className={AMOUNT_CELL}>
            {t("sales.salesInvoices.outstanding")}
          </div>
        ),
        accessorFn: (row) => Number(row.outstandingMinorUnits),
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            {row.original.status === "posted" ? (
              <Amount
                value={row.original.outstandingMinorUnits}
                currency={row.original.currency}
                zeroAsDash
              />
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </div>
        ),
      },
      {
        id: "status",
        header: t("common.status"),
        accessorFn: (row) => t(salesInvoiceStatusLabelKey(row.status)),
        cell: ({ row }) => (
          <Badge
            variant={SALES_INVOICE_STATUS_VARIANT[row.original.status]}
            dot
          >
            {t(salesInvoiceStatusLabelKey(row.original.status))}
          </Badge>
        ),
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) => {
          const invoice = row.original;
          return (
            // Stop clicks (also from the portalled menu) from reaching the row's onClick.
            <div
              className="flex justify-end"
              onClick={(event) => event.stopPropagation()}
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("common.actions")}
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() =>
                      navigate(`${SALES_INVOICES_PATH}/${invoice.id}`)
                    }
                  >
                    {t("documents.open")}
                  </DropdownMenuItem>
                  <Can permission={SALES.create}>
                    {isUnpaid(invoice) ? (
                      <DropdownMenuItem
                        onSelect={() =>
                          navigate(
                            `/sales/payments-received/new?customerId=${invoice.customerId}&invoiceId=${invoice.id}`,
                          )
                        }
                      >
                        {t("sales.salesInvoices.recordPayment")}
                      </DropdownMenuItem>
                    ) : null}
                    {invoice.status === "draft" ? (
                      <>
                        <DropdownMenuItem
                          onSelect={() => void actions.post(invoice.id)}
                        >
                          {t("sales.salesInvoices.post")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => void actions.cancel(invoice.id)}
                        >
                          {t("sales.salesInvoices.cancel")}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    {invoice.status === "draft" ||
                    invoice.status === "cancelled" ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-danger focus:bg-danger-soft focus:text-danger"
                          onSelect={() => void actions.remove(invoice.id)}
                        >
                          {t("common.delete")}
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
    <Can permission={SALES.create}>
      <Button asChild>
        <Link to={`${SALES_INVOICES_PATH}/new`}>
          <Plus />
          {t("sales.salesInvoices.newInvoice")}
        </Link>
      </Button>
    </Can>
  );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("sales.tabs.salesInvoices")}
        description={t("sales.salesInvoices.pageDescription")}
        actions={
          <div className="flex flex-wrap gap-2">
            <ExportButton onClick={() => void exportAll()} busy={exporting} disabled={!page?.total} />
            {newButton}
          </div>
        }
      />
      <ListTotals
        totals={page?.totals ?? []}
        countLabel={(count) => t("sales.salesInvoices.resultCount", { count })}
        outstandingLabel={t("sales.salesInvoices.outstanding")}
      />
      <DataTable
        columns={[...columns.slice(0, 2), ...branch.columns, ...columns.slice(2)]}
        data={rows}
        isLoading={isLoading}
        server={serverPaging(list, page?.total ?? 0)}
        searchable
        searchPlaceholder={t("sales.salesInvoices.search")}
        onRowClick={(invoice) =>
          navigate(`${SALES_INVOICES_PATH}/${invoice.id}`)
        }
        emptyState={
          status === "all" && !list.committedSearch && !params.get("from") ? (
            <EmptyState
              icon={<FileText />}
              title={t("sales.salesInvoices.emptyTitle")}
              description={t("sales.salesInvoices.emptyDescription")}
              action={newButton}
            />
          ) : undefined
        }
        toolbar={
          <>
            {<div className="flex flex-wrap items-center gap-2">
            {branches.length > 1 ? (
              <Select
                value={branchFilter}
                onValueChange={(value) =>
                  update({ branch: value === ALL_BRANCHES ? null : value })
                }
              >
                <SelectTrigger className="h-9 w-44" aria-label={t("branches.label")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_BRANCHES}>{t("branches.all")}</SelectItem>
                  {branches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <PartyFilter kind="customerId" value={params.get("party")} onChange={(id) => update({ party: id })} />
            <DateRangeFilter
              from={params.get("from")}
              to={params.get("to")}
              onChange={(from, to) => update({ from, to })}
            />
            <StatusTabs
              tabs={STATUS_TABS}
              value={status}
              onChange={(tab) => update({ status: tab === "all" ? null : tab })}
              label={(tab) =>
                tab === "all"
                  ? t("documents.all")
                  : tab === "unpaid"
                    ? t("sales.salesInvoices.unpaid")
                    : t(salesInvoiceStatusLabelKey(tab))
              }
              counts={counts}
            />
            {(reps ?? []).length > 0 ? (
              <Select
                value={repFilter}
                onValueChange={(value) =>
                  update({ rep: value === ALL_REPS ? null : value })
                }
              >
                <SelectTrigger
                  className="h-9 w-44"
                  aria-label={t("salesReps.field")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_REPS}>
                    {t("salesReps.allReps")}
                  </SelectItem>
                  <SelectItem value={NO_REP}>{t("salesReps.noRep")}</SelectItem>
                  {(reps ?? []).map((rep) => (
                    <SelectItem key={rep.id} value={rep.id}>
                      {rep.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>}
          </>
        }
      />
    </div>
  );
}
