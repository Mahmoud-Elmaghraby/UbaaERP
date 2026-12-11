import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type {
  DocumentTotalMismatchDto,
  LedgerIntegrityRowDto,
  UnpostedDocumentDto,
} from "@erp-platform/contracts";
import {
  Badge,
  Button,
  PageHeader,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from "@erp-platform/ui";
import { CheckCircle2, RefreshCw, TriangleAlert } from "lucide-react";

import { Amount, AMOUNT_CELL } from "../../../../components/amount";
import { useLedgerIntegrity } from "../../api/journal-entries/queries";

/**
 * /accounting/integrity — فحص سلامة البيانات: every control account in the books against what its
 * sub-ledger holds right now (customer and supplier balances, cheques, each treasury, stock value,
 * employee loans, unpaid salaries, GRNI, commissions payable, the fixed-asset register). A difference lists the manual entries that name no party — the
 * usual cause — so the accountant can fix them with a reversing entry.
 */
export function LedgerIntegrityPage() {
  const { t } = useTranslation();
  const { data, isLoading, isFetching, refetch } = useLedgerIntegrity();
  const rows = data?.rows ?? [];
  const off = rows.filter((row) => row.differenceMinorUnits !== "0");

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("accounting.integrity.title")}
        description={t("accounting.integrity.subtitle")}
        actions={
          <Button
            variant="outline"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            <RefreshCw
              className={cn("me-1 h-4 w-4", isFetching && "animate-spin")}
            />
            {t("accounting.integrity.recheck")}
          </Button>
        }
      />

      {isLoading ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border p-4 text-sm font-medium",
              off.length === 0
                ? "border-success/40 bg-success/10 text-success"
                : "border-destructive/40 bg-destructive/10 text-destructive",
            )}
          >
            {off.length === 0 ? (
              <CheckCircle2 className="h-5 w-5" />
            ) : (
              <TriangleAlert className="h-5 w-5" />
            )}
            {off.length === 0
              ? t("accounting.integrity.allGood")
              : t("accounting.integrity.someOff", { count: off.length })}
          </div>

          <div className="overflow-x-auto rounded-lg border">
            <Table className="min-w-[760px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("accounting.integrity.check")}</TableHead>
                  <TableHead>{t("accounting.integrity.account")}</TableHead>
                  <TableHead className={AMOUNT_CELL}>
                    {t("accounting.integrity.ledger")}
                  </TableHead>
                  <TableHead className={AMOUNT_CELL}>
                    {t("accounting.integrity.subledger")}
                  </TableHead>
                  <TableHead className={AMOUNT_CELL}>
                    {t("accounting.integrity.difference")}
                  </TableHead>
                  <TableHead className="w-28" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <IntegrityRow
                    key={`${row.key}-${row.accountId ?? row.label}`}
                    row={row}
                    currency={data!.currency}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("accounting.integrity.footnote")}
          </p>
          {/* Gap #82: stored document totals checked against their lines (migration 0148). */}
          <DocumentTotalsCheck mismatches={data?.documentTotalMismatches ?? []} currency={data!.currency} />
          {/* A7: posted documents that never reached the books. */}
          <UnpostedDocumentsCheck documents={data?.unpostedDocuments ?? []} />
        </>
      )}
    </div>
  );
}

function IntegrityRow({
  row,
  currency,
}: {
  row: LedgerIntegrityRowDto;
  currency: string;
}) {
  const { t } = useTranslation();
  const ok = row.differenceMinorUnits === "0";
  const title = row.label ?? t(`accounting.integrity.keys.${row.key}`);
  return (
    <>
      <TableRow className={cn(!ok && "bg-destructive/5")}>
        <TableCell>
          <div className="font-medium">
            {row.key === "treasury"
              ? `${t("accounting.integrity.keys.treasury")}: ${title}`
              : title}
          </div>
          {row.foreignExcluded > 0 ? (
            <div className="text-xs text-muted-foreground">
              {t("accounting.integrity.foreignExcluded", {
                count: row.foreignExcluded,
              })}
            </div>
          ) : null}
        </TableCell>
        <TableCell>
          {row.accountId ? (
            <Link
              className="hover:underline"
              to={`/accounting/reports/general-ledger?account=${row.accountId}`}
            >
              <span className="me-2 tabular-nums text-muted-foreground">
                {row.accountCode}
              </span>
              {row.accountName}
            </Link>
          ) : (
            <span className="text-destructive">
              {t("accounting.integrity.notMapped")}
            </span>
          )}
        </TableCell>
        <TableCell className={AMOUNT_CELL}>
          <Amount
            value={row.ledgerMinorUnits}
            currency={currency}
            hideCurrency
          />
        </TableCell>
        <TableCell className={AMOUNT_CELL}>
          {row.link ? (
            <Link className="hover:underline" to={row.link}>
              <Amount
                value={row.subledgerMinorUnits}
                currency={currency}
                hideCurrency
              />
            </Link>
          ) : (
            <Amount
              value={row.subledgerMinorUnits}
              currency={currency}
              hideCurrency
            />
          )}
        </TableCell>
        <TableCell
          className={cn(AMOUNT_CELL, !ok && "font-semibold text-destructive")}
        >
          <Amount
            value={row.differenceMinorUnits}
            currency={currency}
            hideCurrency
            zeroAsDash
          />
        </TableCell>
        <TableCell>
          {ok ? (
            <Badge variant="success">{t("accounting.integrity.matched")}</Badge>
          ) : (
            <Badge variant="danger">{t("accounting.integrity.mismatch")}</Badge>
          )}
        </TableCell>
      </TableRow>
      {row.unexplained.count > 0 && (!ok || !MANUAL_BY_DESIGN.has(row.key)) ? (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={6} className="bg-muted/30 py-2 text-xs">
            <span className="text-muted-foreground">
              {t(
                DOCUMENTS_ONLY.has(row.key)
                  ? "accounting.integrity.manualOnLocked"
                  : "accounting.integrity.unexplained",
                { count: row.unexplained.count },
              )}{" "}
              (
              <Amount
                value={row.unexplained.totalMinorUnits}
                currency={currency}
              />
              ):
            </span>{" "}
            {row.unexplained.entries.map((entry, index) => (
              <span key={entry.id}>
                {index > 0 ? "، " : null}
                <Link
                  className="text-primary hover:underline"
                  to={`/accounting/journal-entries/${entry.id}`}
                >
                  {entry.number}
                </Link>
              </span>
            ))}
            {row.unexplained.count > row.unexplained.entries.length
              ? " …"
              : null}
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/** Accounts only documents move: any manual line on them is suspect. */
const DOCUMENTS_ONLY = new Set<LedgerIntegrityRowDto["key"]>([
  "notes_receivable",
  "notes_payable",
  "inventory",
  "grni",
  "commissions_payable",
]);

/** An asset's purchase is a manual entry by design: its lines are listed only when the row is off. */
const MANUAL_BY_DESIGN = new Set<LedgerIntegrityRowDto["key"]>([
  "fixed_assets_cost",
  "fixed_assets_depreciation",
]);

const DOCUMENT_ROUTES: Record<DocumentTotalMismatchDto["documentType"], string> = {
  sales_invoice: "/sales/sales-invoices",
  sales_credit_note: "/sales/sales-credit-notes",
  purchase_invoice: "/purchases/purchase-invoices",
  purchase_debit_note: "/purchases/debit-notes",
};

/** Every invoice / credit / debit note's stored total equals its lines — or the ones that don't. */
function DocumentTotalsCheck({ mismatches, currency }: { mismatches: DocumentTotalMismatchDto[]; currency: string }) {
  const { t } = useTranslation();
  return (
    <section className="rounded-xl border bg-card p-5 shadow-card">
      <h2 className="mb-2 flex items-center gap-2 text-base font-semibold">
        {mismatches.length === 0 ? (
          <CheckCircle2 className="h-4 w-4 text-success" />
        ) : (
          <TriangleAlert className="h-4 w-4 text-danger" />
        )}
        {t("accounting.integrity.documentTotals.title")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {mismatches.length === 0
          ? t("accounting.integrity.documentTotals.allGood")
          : t("accounting.integrity.documentTotals.someOff", { count: mismatches.length })}
      </p>
      {mismatches.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-1 text-sm">
          {mismatches.map((m) => (
            <li key={m.documentId} className="flex flex-wrap items-baseline gap-2">
              <Link to={`${DOCUMENT_ROUTES[m.documentType]}/${m.documentId}`} className="text-primary hover:underline">
                {t(`audit.entities.${m.documentType}`)} {m.number ?? ""}
              </Link>
              <span className="text-muted-foreground">
                {t("accounting.integrity.documentTotals.stored")}:{" "}
                <Amount value={m.storedMinorUnits} currency={currency} />
              </span>
              <span className="text-muted-foreground">
                {t("accounting.integrity.documentTotals.expected")}:{" "}
                <Amount value={m.expectedMinorUnits} currency={currency} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Where each kind of document opens (pages without one per document open the list). */
const UNPOSTED_ROUTES: Record<UnpostedDocumentDto["documentType"], (id: string) => string> = {
  sales_invoice: (id) => `/sales/sales-invoices/${id}`,
  sales_credit_note: (id) => `/sales/sales-credit-notes/${id}`,
  payment_received: (id) => `/sales/payments-received/${id}`,
  financial_credit_note: (id) => `/sales/financial-credit-notes/${id}`,
  purchase_invoice: (id) => `/purchases/purchase-invoices/${id}`,
  purchase_debit_note: (id) => `/purchases/debit-notes/${id}`,
  supplier_payment: (id) => `/purchases/supplier-payments/${id}`,
  financial_debit_note: (id) => `/purchases/financial-debit-notes/${id}`,
  treasury_voucher: () => "/treasury/vouchers",
  commission_sheet: (id) => `/sales/commissions/${id}`,
  commission_payment: () => "/sales/commissions",
  hr_payroll: (id) => `/hr/payroll/${id}`,
  hr_payroll_payment: () => "/hr/payroll",
};

/** A7: every posted financial document has its journal entry — or the ones that don't, and why. */
function UnpostedDocumentsCheck({ documents }: { documents: UnpostedDocumentDto[] }) {
  const { t } = useTranslation();
  return (
    <section className="rounded-xl border bg-card p-5 shadow-card">
      <h2 className="mb-2 flex items-center gap-2 text-base font-semibold">
        {documents.length === 0 ? (
          <CheckCircle2 className="h-4 w-4 text-success" />
        ) : (
          <TriangleAlert className="h-4 w-4 text-danger" />
        )}
        {t("accounting.integrity.unposted.title")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {documents.length === 0
          ? t("accounting.integrity.unposted.allGood")
          : t("accounting.integrity.unposted.someOff", { count: documents.length })}
      </p>
      {documents.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-1 text-sm">
          {documents.map((d) => (
            <li key={`${d.documentType}-${d.documentId}`} className="flex flex-wrap items-baseline gap-2">
              <Link to={UNPOSTED_ROUTES[d.documentType](d.documentId)} className="text-primary hover:underline">
                {t(`accounting.journalEntries.sourceRef.${d.documentType}`)} {d.number ?? ""}
              </Link>
              {d.date ? <span className="tabular-nums text-muted-foreground">{d.date}</span> : null}
              <Badge variant={d.outboxStatus === "failed" ? "danger" : "secondary"}>
                {t(`accounting.integrity.unposted.status.${d.outboxStatus ?? "none"}`)}
              </Badge>
              {d.outboxError ? (
                <span className="text-xs text-muted-foreground">{d.outboxError}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-3 text-xs text-muted-foreground">{t("accounting.integrity.unposted.hint")}</p>
    </section>
  );
}
