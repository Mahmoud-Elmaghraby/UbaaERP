import { useMemo, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ColumnDef } from "@tanstack/react-table";
import type {
  ChequeSummaryDto,
  IssuedChequeDto,
  ReceivedChequeDto,
} from "@erp-platform/contracts";
import {
  Button,
  Can,
  cn,
  PageHeader,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useHasPermission,
} from "@erp-platform/ui";
import { Banknote } from "lucide-react";

import { useChequeSummary } from "../../api/cheques/queries";
import { ServerDocumentList } from "../../../../components/list/server-document-list";
import { minorUnitsToDecimalString } from "../../../../lib/money";
import { Amount, AMOUNT_CELL } from "../../../../components/amount";
import { formatDate } from "../../../../lib/format-date";
import {
  ChequeDueDate,
  ChequeStatusBadge,
} from "../../../../components/document/cheque-fields";
import { PAYMENTS_RECEIVED_PATH } from "../payments-received/payment-received-status";
import { useChequeActions } from "./use-cheque-actions";
import { PURCH, SALES } from "../../../../lib/permissions";

export const CHEQUES_PATH = "/treasury/cheques";
export const SUPPLIER_PAYMENTS_PATH = "/purchases/supplier-payments";

type Side = "received" | "issued";
type ReceivedFilter = "all" | ReceivedChequeDto["status"];
type IssuedFilter = "all" | IssuedChequeDto["status"];
const RECEIVED_FILTERS: readonly ReceivedFilter[] = [
  "all",
  "in_hand",
  "collected",
  "bounced",
  "endorsed",
];
const ISSUED_FILTERS: readonly IssuedFilter[] = ["all", "issued", "cleared", "bounced"];

function Sums({ sums }: { sums: Map<string, bigint> }) {
  if (sums.size === 0) return <Amount value="0" zeroAsDash />;
  return (
    <span className="flex flex-col">
      {[...sums].map(([currency, minor]) => (
        <Amount key={currency} value={minor.toString()} currency={currency} />
      ))}
    </span>
  );
}

function Kpi({
  label,
  value,
  hint,
  loading,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  loading?: boolean;
  tone?: "danger" | "warning";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4 shadow-card">
      <span className="text-[13px] text-muted-foreground">{label}</span>
      {loading ? (
        <Skeleton className="h-7 w-24" />
      ) : (
        <span
          className={cn(
            "text-xl font-bold",
            tone === "danger" && "text-danger",
            tone === "warning" && "text-warning",
          )}
        >
          {value}
        </span>
      )}
      {hint ? (
        <span className="truncate text-xs text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  );
}

/** /treasury/cheques — أوراق القبض (customer cheques) and أوراق الدفع (our cheques to suppliers). */
export function ChequesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const canSales = useHasPermission(SALES.view);
  const canPurchases = useHasPermission(PURCH.view);
  // Each side shows by its own permission; a purchases-only user lands on أوراق الدفع.
  const side: Side =
    canPurchases && (params.get("tab") === "issued" || !canSales)
      ? "issued"
      : "received";
  const { data: receivedSummary, isLoading: receivedLoading } = useChequeSummary("received", canSales);
  const { data: issuedSummary, isLoading: issuedLoading } = useChequeSummary("issued", canPurchases);
  const { open: openAction, editDetails, showHistory, dialog: actionDialog } = useChequeActions();

  // The cards, from the server's summary over every cheque the user may see (gap #59).
  const kpis = useMemo(() => {
    const sums = (rows: ChequeSummaryDto[] | undefined, pick: (row: ChequeSummaryDto) => string) =>
      new Map((rows ?? []).map((row) => [row.currency, BigInt(pick(row))] as const).filter(([, minor]) => minor > 0n));
    return {
      inHand: sums(receivedSummary, (row) => row.openMinorUnits),
      inHandCount: (receivedSummary ?? []).reduce((sum, row) => sum + row.openCount, 0),
      dueSoon: sums(receivedSummary, (row) => row.dueSoonMinorUnits),
      overdue: sums(receivedSummary, (row) => row.overdueMinorUnits),
      issuedOutstanding: sums(issuedSummary, (row) => row.openMinorUnits),
      issuedCount: (issuedSummary ?? []).reduce((sum, row) => sum + row.openCount, 0),
    };
  }, [receivedSummary, issuedSummary]);

  const receivedColumns = useMemo<ColumnDef<ReceivedChequeDto>[]>(
    () => [
      {
        id: "chequeNumber",
        header: t("cheques.number"),
        accessorFn: (row) => row.chequeNumber ?? "",
        cell: ({ row }) => (
          <span className="font-semibold tabular-nums" dir="ltr">
            {row.original.chequeNumber ?? "—"}
          </span>
        ),
      },
      {
        id: "bank",
        header: t("cheques.bank"),
        accessorFn: (row) => row.bank ?? "—",
      },
      {
        accessorKey: "customerName",
        header: t("cheques.customer"),
        cell: ({ row }) => (
          <span className="font-medium">{row.original.customerName}</span>
        ),
      },
      {
        accessorKey: "paymentNumber",
        header: t("cheques.receipt"),
        cell: ({ row }) => (
          <Link
            to={`${PAYMENTS_RECEIVED_PATH}/${row.original.id}`}
            className="tabular-nums text-primary hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            {row.original.paymentNumber}
          </Link>
        ),
      },
      {
        id: "dueDate",
        header: t("cheques.dueDate"),
        accessorFn: (row) => row.dueDate ?? "",
        cell: ({ row }) => (
          <ChequeDueDate
            dueDate={row.original.dueDate}
            formatted={formatDate(row.original.dueDate)}
            active={row.original.status === "in_hand"}
          />
        ),
      },
      {
        id: "amount",
        header: () => <div className={AMOUNT_CELL}>{t("cheques.amount")}</div>,
        accessorFn: (row) => Number(row.amount.amountMinorUnits),
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount
              value={row.original.amount.amountMinorUnits}
              currency={row.original.amount.currency}
            />
          </div>
        ),
      },
      {
        id: "status",
        header: t("common.status"),
        accessorFn: (row) => t(`cheques.status.${row.status}`),
        cell: ({ row }) => {
          const cheque = row.original;
          const detail =
            cheque.status === "collected"
              ? cheque.treasuryName
              : cheque.status === "endorsed"
                ? cheque.endorsedToSupplierName
                : null;
          return (
            <div className="flex flex-col items-start gap-0.5">
              <ChequeStatusBadge status={cheque.status} />
              {cheque.status !== "in_hand" && (cheque.statusDate || detail) ? (
                <span className="text-xs text-muted-foreground">
                  {[
                    detail,
                    cheque.statusDate ? formatDate(cheque.statusDate) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) => {
          const cheque = row.original;
          const target = {
            id: cheque.id,
            currency: cheque.amount.currency,
            chequeNumber: cheque.chequeNumber,
            bank: cheque.bank,
            dueDate: cheque.dueDate,
          };
          return (
            <div
              className="flex justify-end gap-1.5"
              onClick={(event) => event.stopPropagation()}
            >
              <Can permission={SALES.paymentsPost}>
                {cheque.status === "in_hand" ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openAction("collect", target)}
                    >
                      {t("cheques.actions.collect")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-danger hover:bg-danger-soft hover:text-danger"
                      onClick={() => openAction("bounce", target)}
                    >
                      {t("cheques.actions.bounce")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => editDetails("received", target)}
                    >
                      {t("cheques.actions.editDetails")}
                    </Button>
                  </>
                ) : null}
                {cheque.status === "collected" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-danger hover:bg-danger-soft hover:text-danger"
                    onClick={() => openAction("undoCollect", target)}
                  >
                    {t("cheques.actions.undoCollect")}
                  </Button>
                ) : null}
                {cheque.status === "bounced" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openAction("represent", target)}
                  >
                    {t("cheques.actions.represent")}
                  </Button>
                ) : null}
              </Can>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => showHistory("received", target)}
              >
                {t("cheques.actions.history")}
              </Button>
            </div>
          );
        },
      },
    ],
    [t, openAction, editDetails, showHistory],
  );

  const issuedColumns = useMemo<ColumnDef<IssuedChequeDto>[]>(
    () => [
      {
        id: "chequeNumber",
        header: t("cheques.number"),
        accessorFn: (row) => row.chequeNumber ?? "",
        cell: ({ row }) => (
          <span className="font-semibold tabular-nums" dir="ltr">
            {row.original.chequeNumber ?? "—"}
          </span>
        ),
      },
      {
        id: "bank",
        header: t("cheques.bank"),
        accessorFn: (row) => row.bank ?? row.treasuryName ?? "—",
      },
      {
        accessorKey: "supplierName",
        header: t("cheques.supplier"),
        cell: ({ row }) => (
          <span className="font-medium">{row.original.supplierName}</span>
        ),
      },
      {
        accessorKey: "paymentNumber",
        header: t("cheques.supplierPayment"),
        cell: ({ row }) => (
          <Link
            to={`${SUPPLIER_PAYMENTS_PATH}/${row.original.id}`}
            className="tabular-nums text-primary hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            {row.original.paymentNumber}
          </Link>
        ),
      },
      {
        id: "dueDate",
        header: t("cheques.dueDate"),
        accessorFn: (row) => row.dueDate ?? "",
        cell: ({ row }) => (
          <ChequeDueDate
            dueDate={row.original.dueDate}
            formatted={formatDate(row.original.dueDate)}
            active={row.original.status === "issued"}
          />
        ),
      },
      {
        id: "amount",
        header: () => <div className={AMOUNT_CELL}>{t("cheques.amount")}</div>,
        accessorFn: (row) => Number(row.amount.amountMinorUnits),
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount
              value={row.original.amount.amountMinorUnits}
              currency={row.original.amount.currency}
            />
          </div>
        ),
      },
      {
        id: "status",
        header: t("common.status"),
        accessorFn: (row) => t(`cheques.status.${row.status}`),
        cell: ({ row }) => (
          <div className="flex flex-col items-start gap-0.5">
            <ChequeStatusBadge status={row.original.status} />
            {row.original.status !== "issued" && row.original.statusDate ? (
              <span className="text-xs text-muted-foreground">
                {formatDate(row.original.statusDate)}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) => {
          const cheque = row.original;
          const target = {
            id: cheque.id,
            currency: cheque.amount.currency,
            chequeNumber: cheque.chequeNumber,
            bank: cheque.bank,
            dueDate: cheque.dueDate,
          };
          return (
            <div
              className="flex justify-end gap-1.5"
              onClick={(event) => event.stopPropagation()}
            >
              <Can permission={PURCH.post}>
                {cheque.status === "issued" ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openAction("clear", target)}
                    >
                      {t("cheques.actions.clear")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-danger hover:bg-danger-soft hover:text-danger"
                      onClick={() => openAction("bounceIssued", target)}
                    >
                      {t("cheques.actions.bounceIssued")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => editDetails("issued", target)}
                    >
                      {t("cheques.actions.editDetails")}
                    </Button>
                  </>
                ) : null}
                {cheque.status === "cleared" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-danger hover:bg-danger-soft hover:text-danger"
                    onClick={() => openAction("undoClear", target)}
                  >
                    {t("cheques.actions.undoClear")}
                  </Button>
                ) : null}
              </Can>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => showHistory("issued", target)}
              >
                {t("cheques.actions.history")}
              </Button>
            </div>
          );
        },
      },
    ],
    [t, openAction, editDetails, showHistory],
  );

  function setSide(next: string) {
    setParams(next === "issued" ? { tab: "issued" } : {}, { replace: true });
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("cheques.title")}
        description={t("cheques.subtitle")}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {canSales ? (
          <>
            <Kpi
              label={t("cheques.kpi.inHand")}
              loading={receivedLoading}
              value={<Sums sums={kpis.inHand} />}
              hint={t("cheques.kpi.count", { count: kpis.inHandCount })}
            />
            <Kpi
              label={t("cheques.kpi.dueThisWeek")}
              loading={receivedLoading}
              tone={kpis.dueSoon.size > 0 ? "warning" : undefined}
              value={<Sums sums={kpis.dueSoon} />}
            />
            <Kpi
              label={t("cheques.kpi.overdue")}
              loading={receivedLoading}
              tone={kpis.overdue.size > 0 ? "danger" : undefined}
              value={<Sums sums={kpis.overdue} />}
            />
          </>
        ) : null}
        <Can permission={PURCH.view}>
          <Kpi
            label={t("cheques.kpi.issuedOutstanding")}
            loading={issuedLoading}
            value={<Sums sums={kpis.issuedOutstanding} />}
            hint={t("cheques.kpi.count", { count: kpis.issuedCount })}
          />
        </Can>
      </div>

      <Tabs value={side} onValueChange={setSide}>
        <TabsList>
          {canSales ? (
            <TabsTrigger value="received">
              {t("cheques.tabs.received")}
            </TabsTrigger>
          ) : null}
          <Can permission={PURCH.view}>
            <TabsTrigger value="issued">{t("cheques.tabs.issued")}</TabsTrigger>
          </Can>
        </TabsList>
        {canSales ? (
          <TabsContent value="received" className="mt-4">
            <ServerDocumentList<ReceivedChequeDto, ReceivedFilter>
              embedded
              title={t("cheques.tabs.received")}
              path="/cheques/received"
              queryKey={["cheques", "received"]}
              tabs={RECEIVED_FILTERS}
              tabLabel={(tab) => (tab === "all" ? t("documents.all") : t(`cheques.status.${tab}`))}
              partyKey="customerId"
              branchColumn={false}
              columns={receivedColumns}
              searchPlaceholder={t("cheques.search")}
              onRowClick={(cheque) => navigate(`${PAYMENTS_RECEIVED_PATH}/${cheque.id}`)}
              empty={{ icon: <Banknote />, title: t("cheques.emptyReceived"), description: t("cheques.emptyReceivedHint") }}
              totals={{ count: (count) => t("cheques.kpi.count", { count }) }}
              exportSpec={{
                fileName: "received-cheques",
                header: [t("cheques.number"), t("cheques.bank"), t("cheques.customer"), t("cheques.receipt"), t("cheques.dueDate"), t("cheques.amount"), t("common.status")],
                row: (row) => [
                  row.chequeNumber ?? "",
                  row.bank ?? "",
                  row.customerName,
                  row.paymentNumber,
                  row.dueDate ?? "",
                  Number(minorUnitsToDecimalString(row.amount.amountMinorUnits)),
                  t(`cheques.status.${row.status}`),
                ],
              }}
            />
          </TabsContent>
        ) : null}
        {canPurchases ? (
          <TabsContent value="issued" className="mt-4">
            <ServerDocumentList<IssuedChequeDto, IssuedFilter>
              embedded
              title={t("cheques.tabs.issued")}
              path="/supplier-payments/cheques"
              queryKey={["cheques", "issued"]}
              tabs={ISSUED_FILTERS}
              tabLabel={(tab) => (tab === "all" ? t("documents.all") : t(`cheques.status.${tab}`))}
              partyKey="supplierId"
              branchColumn={false}
              columns={issuedColumns}
              searchPlaceholder={t("cheques.search")}
              onRowClick={(cheque) => navigate(`${SUPPLIER_PAYMENTS_PATH}/${cheque.id}`)}
              empty={{ icon: <Banknote />, title: t("cheques.emptyIssued"), description: t("cheques.subtitle") }}
              totals={{ count: (count) => t("cheques.kpi.count", { count }) }}
              exportSpec={{
                fileName: "issued-cheques",
                header: [t("cheques.number"), t("cheques.bank"), t("cheques.supplier"), t("cheques.supplierPayment"), t("cheques.dueDate"), t("cheques.amount"), t("common.status")],
                row: (row) => [
                  row.chequeNumber ?? "",
                  row.bank ?? row.treasuryName ?? "",
                  row.supplierName,
                  row.paymentNumber,
                  row.dueDate ?? "",
                  Number(minorUnitsToDecimalString(row.amount.amountMinorUnits)),
                  t(`cheques.status.${row.status}`),
                ],
              }}
            />
          </TabsContent>
        ) : null}
      </Tabs>

      {actionDialog}
    </div>
  );
}
