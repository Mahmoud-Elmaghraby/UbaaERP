import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  Can,
  EmptyState,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
  useHasFeature,
  useHasPermission,
} from '@erp-platform/ui';
import { Ban, Banknote, CheckCircle2, FileQuestion, Info, Pencil, Undo2 } from 'lucide-react';
import { VoidPaymentDialog } from '../../../../components/document/void-payment-dialog';
import { ApiError } from '../../../../lib/api-client';

import { AttachmentsPanel } from '../../../attachments/components/attachments-panel';
import { useSupplier } from '../../api/suppliers/queries';
import { usePurchaseOrder } from '../../api/purchase-orders/queries';
import { usePurchaseInvoice, useVoidPurchaseInvoice } from '../../api/purchase-invoices/queries';
import { useSupplierOutstandingInvoices } from '../../api/supplier-payments/queries';
import { useVariantIndex } from '../../../../components/product/use-variant-index';
import {
  DocumentBody,
  DocumentChain,
  DocumentHeaderBar,
  InfoGrid,
  PanelCard,
  SectionCard,
  TotalsPanel,
  type ChainStep,
} from '../../../../components/document/document-layout';
import { FEATURE_KEYS } from '../../../../lib/feature-keys';
import { INV } from '../../../../lib/permissions';
import { useLandedCostSourceLines } from '../../../inventory/api/landed-costs/queries';
import { formatAmount } from '../../../../lib/money';
import { formatDate } from '../../../../lib/format-date';
import { LineTaxesNote } from '../../../../components/taxes/line-taxes-note';
import { taxTotalsRowsFromDto } from '../../../../components/taxes/tax-totals';
import { lineDiscountText } from '../../../../components/document/direct-lines-editor';
import { PURCHASE_INVOICE_STATUS_VARIANT, purchaseInvoiceNumberLabel, purchaseInvoiceStatusLabelKey } from './purchase-invoice-status';
import { PURCHASE_INVOICES_PATH } from './purchase-invoices-tab';
import { usePurchaseInvoiceActions } from './use-purchase-invoice-actions';
import { QuantityWithUnit } from '../../../../components/product/unit-select';
import { PrintButton } from '../../../../components/printing/print-button';
import { PURCH, PURCH_WRITE } from '../../../../lib/permissions';
import { PurchaseLimitsCallout, confirmPurchaseLimits, usePurchaseLimitsCheck } from '../../lib/purchase-limits';
import { useBranchInfo } from '../../../../components/list/branch-column';
import { DocumentHistory } from '../../../../components/document/document-history';

export function PurchaseInvoiceDetailsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const { data: invoice, isLoading, isError } = usePurchaseInvoice(id);
  const branchInfo = useBranchInfo(invoice?.branchId);
  const { data: order } = usePurchaseOrder(invoice?.purchaseOrderId);
  const { data: supplier } = useSupplier(order?.supplierId);
  const variantIndex = useVariantIndex();
  const actions = usePurchaseInvoiceActions();
  const voidInvoice = useVoidPurchaseInvoice();
  const [voiding, setVoiding] = useState(false);
  // Settings hub limits (price above the last one, supplier number, approval for a direct invoice).
  const { data: limitsCheck } = usePurchaseLimitsCheck('purchase-invoices', invoice?.id, invoice?.status === 'draft');
  const purchaseOrdersEnabled = useHasFeature(FEATURE_KEYS.PURCHASES_PURCHASE_ORDERS);
  const goodsReceiptsEnabled = useHasFeature(FEATURE_KEYS.PURCHASES_GOODS_RECEIPTS);
  const quotationsEnabled = useHasFeature(FEATURE_KEYS.PURCHASES_SUPPLIER_QUOTATIONS);
  // Accounting review A2: a posted freight / customs bill's service line can be spread over goods as a landed cost.
  const landedCostsEnabled = useHasFeature(FEATURE_KEYS.INVENTORY_LANDED_COSTS);
  const canSpreadLandedCost = useHasPermission(INV.landedCostsManage);
  const { data: landedSourceLines } = useLandedCostSourceLines(id, Boolean(id) && landedCostsEnabled && canSpreadLandedCost);
  // Paid / outstanding come from the supplier-payments endpoint (posted invoices only).
  const { data: supplierInvoices } = useSupplierOutstandingInvoices(
    invoice?.status === 'posted' ? order?.supplierId : null,
  );
  const settlement = supplierInvoices?.find((row) => row.purchaseInvoiceId === invoice?.id);
  const fullyPaid = settlement ? BigInt(settlement.outstandingAmount.amountMinorUnits) <= 0n : false;

  const hasLineDiscounts = (invoice?.lines ?? []).some((line) => line.discountType);
  const quantityTotal = useMemo(
    () => (invoice?.lines ?? []).reduce((sum, line) => sum + line.quantityInvoiced, 0),
    [invoice],
  );

  if (isLoading) {
    return (
      <div className="flex flex-col gap-5">
        <Skeleton className="h-14 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (isError || !invoice) {
    return (
      <EmptyState
        icon={<FileQuestion />}
        title={t('documents.notFound')}
        action={
          <Button variant="outline" asChild>
            <Link to={PURCHASE_INVOICES_PATH}>{t('documents.back')}</Link>
          </Button>
        }
      />
    );
  }

  const currency = invoice.totalAmount.currency;
  const isDraft = invoice.status === 'draft';
  const isPosted = invoice.status === 'posted';
  // A cancelled (voided) posted invoice keeps status 'posted' on the server, netted by its reversal.
  const shownStatus = invoice.voided ? 'cancelled' : invoice.status;
  // Migration 0144: a posted, unpaid invoice is cancelled by a full return + debit note.
  const canVoid = isPosted && !invoice.voided && settlement !== undefined && BigInt(settlement?.paidAmount.amountMinorUnits ?? '0') === 0n;

  async function confirmVoid(input: { reason: string; date: string }): Promise<boolean> {
    if (!invoice) return false;
    try {
      await voidInvoice.mutateAsync({ id: invoice.id, input });
      toast.success(t('purchases.purchaseInvoices.voidSuccess'));
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
      return false;
    }
  }

  // Where this invoice sits in the purchasing flow. Steps the tenant turned off are hidden
  // (their documents are auto-created behind the scenes, never shown to the user).
  const steps: ChainStep[] = [];
  if (quotationsEnabled && order?.sourceQuotationId) {
    steps.push({
      key: 'quotation',
      label: t('documents.steps.quotation'),
      state: 'done',
      to: '/purchases/rfqs',
    });
  }
  if (purchaseOrdersEnabled) {
    steps.push({
      key: 'order',
      label: t('documents.steps.purchaseOrder'),
      detail: order?.poNumber,
      state: 'done',
      to: `/purchases/purchase-orders/${invoice.purchaseOrderId}`,
    });
  }
  if (goodsReceiptsEnabled) {
    steps.push({
      key: 'receipt',
      label: t('documents.steps.goodsReceipt'),
      state: 'done',
      to: '/purchases/goods-receipts',
    });
  }
  steps.push({
    key: 'invoice',
    label: t('documents.steps.invoice'),
    detail: purchaseInvoiceNumberLabel(invoice.invoiceNumber, t),
    state: isPosted ? 'done' : 'current',
  });
  steps.push({
    key: 'payment',
    label: t('documents.steps.supplierPayment'),
    state: fullyPaid ? 'done' : isPosted ? 'current' : 'upcoming',
    to: isPosted && order && !fullyPaid
      ? `/purchases/supplier-payments/new?supplierId=${order.supplierId}&invoiceId=${invoice.id}`
      : undefined,
  });

  return (
    <div className="flex flex-col">
      <DocumentHeaderBar
        backTo={PURCHASE_INVOICES_PATH}
        backLabel={t('documents.back')}
        backgroundOf={id}
        eyebrow={t('purchases.tabs.purchaseInvoices')}
        title={<span className="tabular">{purchaseInvoiceNumberLabel(invoice.invoiceNumber, t)}</span>}
        status={
          <Badge variant={PURCHASE_INVOICE_STATUS_VARIANT[shownStatus]} dot>
            {t(purchaseInvoiceStatusLabelKey(shownStatus))}
          </Badge>
        }
        actions={
          <>
          <PrintButton documentType="purchase_invoice" id={invoice.id} />
          <Can permission={PURCH_WRITE}>
            {isDraft || invoice.status === 'cancelled' ? (
              <Can permission={PURCH.cancel}>
                <Button
                  variant="ghost"
                  className="text-danger hover:bg-danger-soft hover:text-danger"
                  disabled={actions.isPending}
                  onClick={async () => {
                    if (await actions.remove(invoice.id)) navigate(PURCHASE_INVOICES_PATH);
                  }}
                >
                  {t('common.delete')}
                </Button>
              </Can>
            ) : null}
            {isDraft ? (
              <>
                {/* Gap #73: a draft is edited on the same page it was created on. */}
                <Can permission={PURCH.create}>
                  <Button variant="outline" asChild disabled={actions.isPending}>
                    <Link to={`${PURCHASE_INVOICES_PATH}/${invoice.id}/edit`}>
                      <Pencil />
                      {t('common.edit')}
                    </Link>
                  </Button>
                </Can>
                <Can permission={PURCH.cancel}>
                  <Button
                    variant="outline"
                    disabled={actions.isPending}
                    onClick={() => void actions.cancel(invoice.id)}
                  >
                    {t('purchases.purchaseInvoices.cancel')}
                  </Button>
                </Can>
                <Can permission={PURCH.post}>
                  <Button
                    disabled={actions.isPending || Boolean(limitsCheck?.blocked)}
                    title={limitsCheck?.blocked ? t('purchases.limits.blockedHint') : undefined}
                    onClick={async () => {
                      // The limits prompt replaces the usual "post?" prompt.
                      const asked = Boolean(limitsCheck?.needsConfirmation);
                      if (!(await confirmPurchaseLimits(limitsCheck, t))) return;
                      void actions.post(invoice.id, asked ? { confirm: false } : undefined);
                    }}
                  >
                    <CheckCircle2 />
                    {t('purchases.purchaseInvoices.post')}
                  </Button>
                </Can>
              </>
            ) : null}
            {isPosted && !invoice.voided ? (
              // Gap #72: return goods of this invoice (its lines filled in).
              <Can permission={PURCH.create}>
                <Button variant="outline" asChild>
                  <Link to={`/purchases/purchase-returns/new?invoiceId=${invoice.id}`}>
                    <Undo2 />
                    {t('purchases.purchaseReturns.fromInvoice')}
                  </Link>
                </Button>
              </Can>
            ) : null}
            {canVoid ? (
              <Can permission={PURCH.cancel}>
                <Button variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setVoiding(true)}>
                  <Ban />
                  {t('purchases.purchaseInvoices.void')}
                </Button>
              </Can>
            ) : null}
            {isPosted && order && settlement && !fullyPaid ? (
              <Can permission={PURCH.create}>
                <Button asChild>
                  <Link to={`/purchases/supplier-payments/new?supplierId=${order.supplierId}&invoiceId=${invoice.id}`}>
                    <Banknote />
                    {t('purchases.purchaseInvoices.pay')}
                  </Link>
                </Button>
              </Can>
            ) : null}
          </Can>
          </>
        }
      />

      <DocumentChain steps={steps} label={t('documents.chain')} />

      <VoidPaymentDialog
        open={voiding}
        onOpenChange={setVoiding}
        number={invoice.invoiceNumber}
        paymentDate={invoice.invoiceDate}
        description={t('purchases.purchaseInvoices.voidDescription')}
        title={t('purchases.purchaseInvoices.voidTitle', { number: invoice.invoiceNumber })}
        confirmLabel={t('purchases.purchaseInvoices.void')}
        reasonPlaceholder={t('purchases.purchaseInvoices.voidReasonPlaceholder')}
        busy={voidInvoice.isPending}
        onConfirm={confirmVoid}
      />

      <DocumentBody
        main={
          <>
            {invoice.voided ? (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2.5 text-sm font-medium text-danger">
                {t('payments.void.notice', { date: formatDate(invoice.voided.date), reason: invoice.voided.reason })}
              </p>
            ) : null}
            {isDraft ? <PurchaseLimitsCallout check={limitsCheck} /> : null}
            {invoice.status !== 'cancelled' ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-info/20 bg-info-soft px-4 py-3 text-[13px] text-info">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {isPosted
                    ? t('purchases.purchaseInvoices.postedNote')
                    : t('purchases.purchaseInvoices.draftNote')}
                </span>
              </div>
            ) : null}

            <SectionCard title={t('documents.info')}>
              <InfoGrid
                items={[
                  ...branchInfo,
                  { label: t('purchases.purchaseInvoices.supplier'), value: supplier?.name },
                  ...(purchaseOrdersEnabled
                    ? [
                        {
                          label: t('purchases.purchaseInvoices.purchaseOrder'),
                          value: <span className="tabular">{order?.poNumber ?? '—'}</span>,
                        },
                      ]
                    : []),
                  ...(invoice.supplierInvoiceNumber
                    ? [
                        {
                          label: t('purchases.purchaseInvoices.supplierInvoiceNumber'),
                          value: <span className="tabular">{invoice.supplierInvoiceNumber}</span>,
                        },
                      ]
                    : []),
                  {
                    label: t('purchases.purchaseInvoices.invoiceDate'),
                    value: <span className="tabular">{invoice.invoiceDate ?? '—'}</span>,
                  },
                  {
                    label: t('purchases.purchaseInvoices.dueDate'),
                    value: <span className="tabular">{invoice.dueDate ?? '—'}</span>,
                  },
                  ...(invoice.notes
                    ? [{ label: t('documents.notes'), value: invoice.notes, wide: true }]
                    : []),
                ]}
              />
            </SectionCard>

            <SectionCard
              title={t('documents.lines')}
              description={`${t('documents.linesCount')}: ${invoice.lines.length}`}
              flush
            >
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-10 text-center">#</TableHead>
                    <TableHead>{t('purchases.purchaseInvoices.lineProduct')}</TableHead>
                    <TableHead className="text-end">{t('documents.quantity')}</TableHead>
                    <TableHead className="text-end">{t('documents.unitPrice')}</TableHead>
                    {hasLineDiscounts ? <TableHead className="text-end">{t('documents.lineDiscount')}</TableHead> : null}
                    <TableHead className="text-end">{t('documents.lineTotal')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invoice.lines.map((line, index) => {
                    const variant = variantIndex.get(line.productVariantId);
                    const spreadable = landedSourceLines?.find(
                      (source) => source.purchaseInvoiceLineId === line.id && BigInt(source.remainingAmount.amountMinorUnits) > 0n,
                    );
                    return (
                      <TableRow key={line.id}>
                        <TableCell className="text-center text-muted-foreground">{index + 1}</TableCell>
                        <TableCell>
                          <div className="flex flex-col leading-snug">
                            <span className="font-medium">{variant?.productName ?? '—'}</span>
                            <span className="text-xs text-muted-foreground">
                              {variant?.sku}
                              {line.notes ? ` · ${line.notes}` : ''}
                            </span>
                            {spreadable ? (
                              <Link
                                className="mt-1 text-xs text-primary hover:underline"
                                to={`/inventory/landed-costs/new?sourceLine=${line.id}`}
                              >
                                {t('purchases.purchaseInvoices.spreadAsLandedCost')}
                              </Link>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="text-end"><QuantityWithUnit quantity={line.quantityInvoiced} productVariantId={line.productVariantId} unitOfMeasureId={line.unitOfMeasureId} /></TableCell>
                        <TableCell className="text-end">
                          {formatAmount(line.unitPrice.amountMinorUnits)}
                        </TableCell>
                        {hasLineDiscounts ? (
                          <TableCell className="text-end tabular-nums text-muted-foreground">{lineDiscountText(line) || '—'}</TableCell>
                        ) : null}
                        <TableCell className="text-end font-semibold">
                          {formatAmount(line.netAmount.amountMinorUnits)}
                          <LineTaxesNote taxes={line.taxes} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {invoice.lines.length === 0 ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={hasLineDiscounts ? 6 : 5} className="h-24 text-center text-muted-foreground">
                        {t('documents.emptyLines')}
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </SectionCard>

            <PanelCard>
              <AttachmentsPanel entityType="purchase_invoice" entityId={invoice.id} />
            </PanelCard>
          </>
        }
        side={<>
            <TotalsPanel
              title={t('documents.summary')}
              rows={[
                { label: t('documents.linesCount'), value: invoice.lines.length },
                { label: t('documents.quantityTotal'), value: quantityTotal },
                // Both discount levels (gap #71); the net below is after them.
                ...(invoice.discountAmount && invoice.discountAmount.amountMinorUnits !== '0'
                  ? [{ label: t('purchases.discounts.total'), value: formatAmount(invoice.discountAmount.amountMinorUnits) }]
                  : []),
                ...taxTotalsRowsFromDto(t, invoice),
                ...(settlement
                  ? [
                      {
                        label: t('purchases.purchaseInvoices.paidAmount'),
                        value: formatAmount(settlement.paidAmount.amountMinorUnits),
                      },
                      {
                        label: t('purchases.purchaseInvoices.outstandingAmount'),
                        value: formatAmount(settlement.outstandingAmount.amountMinorUnits),
                        tone: fullyPaid ? ('muted' as const) : ('danger' as const),
                      },
                    ]
                  : []),
              ]}
              totalLabel={t('documents.total')}
              totalValue={formatAmount(invoice.totalAmount.amountMinorUnits)}
              currency={currency}
            />
            {supplier ? (
              <SectionCard title={t('documents.partyDetails')}>
                <InfoGrid
                  items={[
                    { label: t('purchases.purchaseInvoices.supplier'), value: supplier.name, wide: true },
                    {
                      label: t('documents.code'),
                      value: <span className="tabular">{supplier.code}</span>,
                      wide: true,
                    },
                    ...(supplier.phone
                      ? [
                          {
                            label: t('documents.phone'),
                            value: <span dir="ltr">{supplier.phone}</span>,
                            wide: true,
                          },
                        ]
                      : []),
                    ...(supplier.taxNumber
                      ? [
                          {
                            label: t('documents.taxNumber'),
                            value: <span className="tabular">{supplier.taxNumber}</span>,
                            wide: true,
                          },
                        ]
                      : []),
                  ]}
                />
              </SectionCard>
            ) : null}
            {invoice ? <DocumentHistory entityType="purchase_invoice" entityId={invoice.id} /> : null}
          </>}
      />
    </div>
  );
}
