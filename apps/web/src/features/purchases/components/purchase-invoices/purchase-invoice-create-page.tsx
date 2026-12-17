import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  createPurchaseInvoiceSchema,
  type CreatePurchaseInvoiceDto,
  type CreatePurchaseInvoiceLineDto,
  type PurchaseInvoiceWithLinesDto,
} from '@erp-platform/contracts';
import {
  Badge,
  Button,
  buildCustomFieldsSchema,
  Checkbox,
  CustomFieldsFormSection,
  EmptyState,
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Textarea,
  toast,
  useHasFeature,
} from '@erp-platform/ui';
import { CheckCircle2, FileWarning, Info } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../settings/queries';
import { useWarehouses } from '../../../inventory/api/warehouses/queries';
import { useHasSuppliers, useSupplier } from '../../api/suppliers/queries';
import { usePurchaseOrders } from '../../api/purchase-orders/queries';
import { useCreatePurchaseInvoice, useUpdatePurchaseInvoice } from '../../api/purchase-invoices/queries';
import {
  usePurchaseOrderInvoiceable,
  type InvoiceablePoLine,
  type InvoiceableOrderDiscount,
} from '../../hooks/purchase-invoices/use-purchase-order-invoiceable';
import {
  createEmptyDiscountDraft,
  discountDraftFromDto,
  DiscountFields,
  previewHeaderDiscount,
  resolveDiscountInput,
  type DiscountDraft,
} from '../../../../components/document/discount-fields';
import { ApiError } from '../../../../lib/api-client';
import { FEATURE_KEYS } from '../../../../lib/feature-keys';
import { decimalToMinorUnits, formatAmount, minorUnitsToDecimalString } from '../../../../lib/money';
import { useLineTaxes } from '../../../../components/taxes/use-line-taxes';
import { useDocumentTaxPreview } from '../../../../components/taxes/use-document-taxes';
import { taxTotalsRows } from '../../../../components/taxes/tax-totals';
import {
  DocumentBody,
  DocumentHeaderBar,
  SectionCard,
  TotalsPanel,
} from '../../../../components/document/document-layout';
import {
  DirectLinesEditor,
  lineDiscountText,
  parseLineDiscount,
  newDirectLine,
  parseDirectLines,
  previewDirectLineAmount,
  type DirectLineDraft,
} from '../../../../components/document/direct-lines-editor';
import {
  createEmptyPurchaseInvoiceDrafts,
  previewPoLineAmount,
  PurchaseInvoiceLineItemsEditor,
  type PurchaseInvoiceLineDrafts,
} from './purchase-invoice-line-items-editor';
import { PURCHASE_INVOICES_PATH } from './purchase-invoices-tab';
import { usePurchaseInvoiceActions } from './use-purchase-invoice-actions';
import type { ReceiptLotDto } from '@erp-platform/contracts';
import { emptyReceiptLotsDraft, receiptLotsToDto, withImplicitSingleLotQuantity, type ReceiptLotsDraft } from '../../../../components/document/lot-entry';
import { useVariantLookupMap } from '../../../inventory/api/products/queries';
import { WhenTaxesInUse } from '../../../../components/taxes/when-taxes-in-use';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { LastPurchasePrice } from '../../lib/last-purchase-price';
import { LineExpenseAccountPicker } from './line-expense-account-picker';
import { SupplierPicker } from '../../lib/supplier-picker';
import { draftsFromPrefill, fillMissingPrices, readPrefillLines } from '../../lib/prefill-lines';
import { useDocumentPriceList } from '../../../sales/api/price-lists/use-document-price-list';
import { PriceListSelect } from '../../../sales/components/price-lists/price-list-select';

const PURCHASE_INVOICE_ENTITY_TYPE = 'purchase_invoice';

/** The order's document discount on this invoice's rows (minor units after it) — as the server applies it (gap #71). */
function orderDocumentDiscountPreview(subtotal: bigint, order: InvoiceableOrderDiscount | null): bigint {
  if (!order?.discountType || subtotal <= 0n) return subtotal;
  if (order.discountType === 'percentage') return subtotal - (subtotal * BigInt(Math.round((order.discountPercentage ?? 0) * 100))) / 10000n;
  const fixed = BigInt(order.discountFixedAmount?.amountMinorUnits ?? '0');
  const off = order.subtotalMinor > 0n ? (fixed * subtotal) / order.subtotalMinor : 0n;
  const share = off > fixed ? fixed : off;
  return subtotal - share < 0n ? 0n : subtotal - share;
}

/** Only rows with a positive quantityInvoiced are included (a partial invoice against a
 * purchase order is normal); an invalid quantity (non-numeric, <= 0, or exceeding what's
 * remaining) on any touched row fails the whole submission rather than silently
 * dropping it. An empty unitPrice draft is omitted so the server falls back to the
 * purchase order line's own price. */
function prepareOrderLines(
  invoiceableLines: InvoiceablePoLine[],
  drafts: PurchaseInvoiceLineDrafts,
  taxRuleIdsFor: (line: InvoiceablePoLine) => string[],
  expenseAccountFor: (line: InvoiceablePoLine) => string | null,
): CreatePurchaseInvoiceLineDto[] | null {
  const prepared: CreatePurchaseInvoiceLineDto[] = [];
  for (const line of invoiceableLines) {
    const draft = drafts[line.purchaseOrderLineId];
    if (!draft || draft.quantityInvoiced.trim() === '') continue;
    const quantityInvoiced = Number(draft.quantityInvoiced);
    if (!Number.isFinite(quantityInvoiced) || quantityInvoiced <= 0 || quantityInvoiced > line.remaining) {
      return null;
    }
    let unitPrice: CreatePurchaseInvoiceLineDto['unitPrice'];
    if (draft.unitPrice.trim() !== '') {
      try {
        unitPrice = {
          amountMinorUnits: decimalToMinorUnits(draft.unitPrice),
          currency: line.unitPrice.currency,
        };
      } catch {
        return null;
      }
    }
    prepared.push({
      purchaseOrderLineId: line.purchaseOrderLineId,
      quantityInvoiced,
      unitPrice,
      taxRuleIds: taxRuleIdsFor(line),
      notes: draft.notes.trim() === '' ? undefined : draft.notes,
      expenseAccountId: expenseAccountFor(line),
    });
  }
  return prepared.length > 0 ? prepared : null;
}

function todayIso(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type HeaderFormValues = Omit<CreatePurchaseInvoiceDto, 'lines' | 'directLines'>;

/** Saved lots back as the editor's draft: lot rows, and the same numbers as serials (only the item's kind is read). */
function lotsDraftOf(lots: ReceiptLotDto[] | undefined): ReceiptLotsDraft {
  if (!lots?.length) return emptyReceiptLotsDraft();
  return {
    rows: lots.map((lot) => ({ lotNumber: lot.lotNumber, expiryDate: lot.expiryDate ?? '', quantity: String(lot.quantity) })),
    serialsText: lots.map((lot) => lot.lotNumber).join('\n'),
    serialsExpiry: lots[0]?.expiryDate ?? '',
  };
}

/** A saved draft's lines back as the direct-lines editor's rows (gap #73). */
function directLinesOf(invoice: PurchaseInvoiceWithLinesDto): DirectLineDraft[] {
  return invoice.lines.map((line) => ({
    ...newDirectLine(),
    key: `saved-${line.id}`,
    productVariantId: line.productVariantId,
    unitOfMeasureId: line.unitOfMeasureId,
    quantity: String(line.quantityInvoiced),
    unitPrice: minorUnitsToDecimalString(line.unitPrice.amountMinorUnits),
    notes: line.notes ?? '',
    lots: lotsDraftOf(invoice.source?.lotsByPurchaseOrderLineId[line.purchaseOrderLineId]),
    discount: lineDiscountText(line),
  }));
}

/** Each saved line's tax rules, by the key its editor row uses. */
function savedLineTaxes(invoice: PurchaseInvoiceWithLinesDto, direct: boolean): Record<string, string[]> {
  return Object.fromEntries(
    invoice.lines.map((line) => [direct ? `saved-${line.id}` : line.purchaseOrderLineId, line.taxes.map((tax) => tax.taxRuleId)]),
  );
}

/**
 * New purchase invoice — a full page (claude/ui-redesign-plan.md, Phase 3).
 *
 * Two creation paths, matching PurchaseInvoicesService.create():
 *  - Purchase Orders enabled → invoice against a confirmed order (worksheet of its lines).
 *  - Purchase Orders disabled → "direct" invoice: supplier + free product lines; the
 *    backend creates the hidden order itself. The backend rejects the direct path when
 *    Purchase Orders is on, so only one mode is ever offered.
 * When Goods Receipts is disabled the backend also needs a warehouse to move stock from.
 *
 * `editing` (gap #73, PurchaseInvoiceEditPage): the same page reopens a saved draft, in the mode it was made in
 * (direct, or against its order), and saves it with PATCH.
 */
export function PurchaseInvoiceCreatePage({ editing }: { editing?: PurchaseInvoiceWithLinesDto } = {}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const createInvoice = useCreatePurchaseInvoice();
  const updateInvoice = useUpdatePurchaseInvoice();
  const actions = usePurchaseInvoiceActions();
  const purchaseOrdersEnabled = useHasFeature(FEATURE_KEYS.PURCHASES_PURCHASE_ORDERS);
  const goodsReceiptsEnabled = useHasFeature(FEATURE_KEYS.PURCHASES_GOODS_RECEIPTS);
  const directMode = editing?.source ? editing.source.direct : !purchaseOrdersEnabled;
  const needsWarehouse = editing?.source ? Boolean(editing.source.warehouseId) || !goodsReceiptsEnabled : !goodsReceiptsEnabled;
  const variantMap = useVariantLookupMap();
  // A service line's own expense account (migration 0168), by the row's key: the direct editor's line key, or the
  // order line id. Sent only while the row's item is a service (a product changed to a stock item drops it).
  const [lineAccounts, setLineAccounts] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(
      (editing?.lines ?? []).map((line) => [directMode ? `saved-${line.id}` : line.purchaseOrderLineId, line.expenseAccountId ?? null]),
    ),
  );
  const serviceAccount = (key: string, productVariantId: string): string | null =>
    variantMap.get(productVariantId)?.itemType === 'service' ? (lineAccounts[key] ?? null) : null;
  const accountPicker = (key: string, productVariantId: string) => (
    <LineExpenseAccountPicker
      productVariantId={productVariantId}
      value={lineAccounts[key]}
      onChange={(accountId) => setLineAccounts((current) => ({ ...current, [key]: accountId }))}
    />
  );

  const { data: purchaseOrders, isLoading: ordersLoading } = usePurchaseOrders();
  // Direct mode only needs to know there is a supplier to pick (the picker searches the server, gap #59).
  const { data: hasSuppliers, isLoading: suppliersLoading } = useHasSuppliers();
  const { data: warehouses } = useWarehouses();
  const { data: definitions, isLoading: definitionsLoading } = useCustomFieldDefinitions(
    PURCHASE_INVOICE_ENTITY_TYPE,
  );

  const [drafts, setDrafts] = useState<PurchaseInvoiceLineDrafts>({});
  const location = useLocation();
  // Direct invoice from the low-stock list (Purchase Orders off): its items arrive as router state.
  // Direct invoice: the document discount typed here (gap #71).
  const [discountDraft, setDiscountDraft] = useState<DiscountDraft>(() =>
    editing && directMode
      ? discountDraftFromDto({
          discountType: editing.discountType ?? null,
          discountPercentage: editing.discountPercentage ?? null,
          discountFixedAmount: editing.discountFixedAmount ?? null,
        })
      : createEmptyDiscountDraft(),
  );
  const [directLines, setDirectLines] = useState<DirectLineDraft[]>(() => {
    if (editing && directMode) return directLinesOf(editing);
    const prefill = readPrefillLines(location.state);
    return prefill.length > 0 ? draftsFromPrefill(prefill) : [newDirectLine()];
  });
  const [linesError, setLinesError] = useState<string | null>(null);
  // A ref, not state: the clicked button sets it right before the form's submit
  // handler runs, and that handler must see the new value in the same tick.
  const submitIntent = useRef<'draft' | 'post'>('draft');

  // Only a confirmed purchase order (any status past 'draft'/'cancelled') can be invoiced
  // — matches PurchaseInvoicesService.create()'s own check.
  const invoiceableOrders = useMemo(
    () => (purchaseOrders ?? []).filter((po) => po.status !== 'draft' && po.status !== 'cancelled'),
    [purchaseOrders],
  );

  const formSchema = useMemo(() => {
    // The form starts the ids it doesn't use as '' (an order on a direct invoice, a supplier on an order's invoice):
    // '' means "not given" here, not an invalid id — otherwise the save silently failed validation.
    const optionalId = z.union([z.guid(), z.literal('')]).optional();
    const staticSchema = createPurchaseInvoiceSchema
      .omit({
        lines: true,
        directLines: true,
        customFields: true,
      })
      .extend({ purchaseOrderId: optionalId, supplierId: optionalId, warehouseId: optionalId });
    if (!definitions) return staticSchema;
    return staticSchema.extend({ customFields: buildCustomFieldsSchema(definitions) });
  }, [definitions]);

  const form = useForm<HeaderFormValues>({
    resolver: zodResolver(formSchema as z.ZodType<HeaderFormValues, HeaderFormValues>),
    defaultValues: editing
      ? {
          purchaseOrderId: directMode ? '' : editing.purchaseOrderId,
          supplierId: editing.source?.supplierId ?? '',
          warehouseId: editing.source?.warehouseId ?? '',
          supplierInvoiceNumber: editing.supplierInvoiceNumber ?? '',
          invoiceDate: editing.invoiceDate ?? todayIso(),
          dueDate: editing.dueDate ?? '',
          pricesIncludeTax: editing.pricesIncludeTax,
          notes: editing.notes ?? '',
          customFields: editing.customFields,
        }
      : {
          // Opened from a purchase order's page: /purchases/purchase-invoices/new?purchaseOrderId=…
          purchaseOrderId: new URLSearchParams(window.location.search).get('purchaseOrderId') ?? '',
          supplierId: '',
          warehouseId: '',
          supplierInvoiceNumber: '',
          invoiceDate: todayIso(),
          dueDate: '',
          pricesIncludeTax: false,
          notes: '',
          customFields: {},
        },
  });

  // Sensible defaults once the lists load.
  useEffect(() => {
    if (!directMode && !form.getValues('purchaseOrderId') && invoiceableOrders[0]) {
      form.setValue('purchaseOrderId', invoiceableOrders[0].id);
    }
  }, [directMode, invoiceableOrders, form]);
  useEffect(() => {
    if (needsWarehouse && !form.getValues('warehouseId') && warehouses?.[0]) {
      form.setValue('warehouseId', warehouses[0].id);
    }
  }, [needsWarehouse, warehouses, form]);

  const selectedPurchaseOrderId = form.watch('purchaseOrderId');
  const selectedSupplierId = form.watch('supplierId');
  const invoiceDate = form.watch('invoiceDate');
  const { lines: invoiceableLines, orderDiscount, isLoading: invoiceableLoading } = usePurchaseOrderInvoiceable(
    directMode ? null : selectedPurchaseOrderId,
  );

  const selectedOrder = invoiceableOrders.find((po) => po.id === selectedPurchaseOrderId);
  const { data: supplier } = useSupplier((directMode ? selectedSupplierId : selectedOrder?.supplierId) || null);
  const currency = directMode
    ? (supplier?.defaultCurrency ?? '')
    : (invoiceableLines[0]?.unitPrice.currency ?? '');

  // Supplier price list (direct invoices): follows the supplier's default, can be switched by hand.
  const { priceListId, setPriceListId, pricer } = useDocumentPriceList<DirectLineDraft>({
    partyPriceListId: supplier?.priceListId,
    partyId: directMode ? selectedSupplierId : null,
    currency,
    variants: variantMap,
    setLines: setDirectLines,
    kind: 'purchase',
    date: invoiceDate,
  });

  useEffect(() => {
    if (directMode) setDirectLines((current) => fillMissingPrices(current, variantMap, pricer));
  }, [directMode, variantMap, pricer]);

  // The invoicing worksheet's rows depend entirely on which purchase order is selected —
  // reset the drafts whenever that changes, same as the delivering/returnable worksheets.
  useEffect(() => {
    const empty = createEmptyPurchaseInvoiceDrafts(invoiceableLines);
    // Editing an order's invoice: its saved rows fill the worksheet (the order can't change).
    if (editing && !directMode) {
      for (const line of editing.lines) {
        if (!empty[line.purchaseOrderLineId]) continue;
        empty[line.purchaseOrderLineId] = {
          quantityInvoiced: String(line.quantityInvoiced),
          unitPrice: minorUnitsToDecimalString(line.unitPrice.amountMinorUnits),
          notes: line.notes ?? '',
        };
      }
    }
    setDrafts(empty);
  }, [selectedPurchaseOrderId, invoiceableLines.length]);

  // Due date follows the supplier's payment terms unless the user already set one (a saved draft keeps its own
  // until its date is changed).
  useEffect(() => {
    if (editing && !form.getFieldState('invoiceDate').isDirty && !form.getFieldState('supplierId').isDirty) return;
    if (supplier?.paymentTermsDays != null && invoiceDate && !form.getFieldState('dueDate').isDirty) {
      form.setValue('dueDate', addDays(invoiceDate, supplier.paymentTermsDays));
    }
  }, [supplier, invoiceDate, form]);

  const lineTaxes = useLineTaxes('purchases', supplier?.withholdingTaxRuleId, editing ? savedLineTaxes(editing, directMode) : undefined);
  const pricesIncludeTax = form.watch('pricesIncludeTax') ?? false;
  const previewLines = directMode
    ? directLines.map((line) => ({
        amountMinor: previewDirectLineAmount(line),
        taxRuleIds: line.productVariantId ? lineTaxes.valueFor(line.key, line.productVariantId) : [],
      }))
    : invoiceableLines.map((line) => ({
        amountMinor: previewPoLineAmount(line, drafts[line.purchaseOrderLineId]),
        taxRuleIds: lineTaxes.valueFor(line.purchaseOrderLineId, line.productVariantId),
      }));
  const filledCount = previewLines.filter((line) => line.amountMinor !== null).length;
  // The document discount (gap #71): typed here on a direct invoice; the order's on an invoice of an order (the
  // server applies it — a fixed amount for the share of the order invoiced). Spread over the lines for the preview.
  const subtotalMinor = previewLines.reduce((sum, line) => sum + (line.amountMinor ? BigInt(line.amountMinor) : 0n), 0n);
  const afterDocumentDiscount = directMode
    ? previewHeaderDiscount(subtotalMinor, discountDraft, currency)
    : orderDocumentDiscountPreview(subtotalMinor, orderDiscount);
  const discountedPreviewLines =
    subtotalMinor > 0n && afterDocumentDiscount !== subtotalMinor
      ? previewLines.map((line) => ({
          ...line,
          amountMinor: line.amountMinor === null ? null : ((BigInt(line.amountMinor) * afterDocumentDiscount) / subtotalMinor).toString(),
        }))
      : previewLines;
  const preview = useDocumentTaxPreview(discountedPreviewLines, pricesIncludeTax);

  async function onSubmit(headerValues: HeaderFormValues) {
    setLinesError(null);
    const common = {
      pricesIncludeTax: headerValues.pricesIncludeTax ?? false,
      invoiceDate: headerValues.invoiceDate || undefined,
      dueDate: headerValues.dueDate || undefined,
      notes: headerValues.notes || undefined,
      supplierInvoiceNumber: headerValues.supplierInvoiceNumber || undefined,
      customFields: headerValues.customFields,
      warehouseId: needsWarehouse ? headerValues.warehouseId || undefined : undefined,
    };

    let payload: CreatePurchaseInvoiceDto;
    if (directMode) {
      if (!headerValues.supplierId) {
        form.setError('supplierId', { message: t('purchases.purchaseInvoices.supplier') });
        return;
      }
      const parsed = parseDirectLines(directLines, currency);
      const lineDiscounts = directLines.map((line) => parseLineDiscount(line.discount ?? '', currency));
      const documentDiscount = resolveDiscountInput(discountDraft, currency);
      if (!parsed || lineDiscounts.some((d) => d === null) || documentDiscount === 'invalid') {
        setLinesError(t('purchases.purchaseInvoices.linesError'));
        return;
      }
      // When this invoice also receives the goods, tracked items need their lots/serials.
      const lotsByIndex: (ReceiptLotDto[] | undefined)[] = [];
      for (const [index, line] of directLines.entries()) {
        const trackingType = needsWarehouse ? (variantMap.get(line.productVariantId)?.trackingType ?? 'none') : 'none';
        if (trackingType === 'none') {
          lotsByIndex.push(undefined);
          continue;
        }
        const quantity = parsed[index]!.quantity;
        const result = receiptLotsToDto(trackingType, withImplicitSingleLotQuantity(line.lots, quantity), quantity);
        if ('error' in result) {
          setLinesError(t(`lots.errors.${result.error}`));
          return;
        }
        lotsByIndex.push(result.lots);
      }
      payload = {
        ...common,
        ...documentDiscount,
        supplierId: headerValues.supplierId,
        directLines: parsed.map(({ quantity, ...rest }, index) => ({
          ...rest,
          ...lineDiscounts[index]!,
          quantityInvoiced: quantity,
          lots: lotsByIndex[index],
          taxRuleIds: lineTaxes.valueFor(directLines[index]!.key, rest.productVariantId),
          expenseAccountId: serviceAccount(directLines[index]!.key, rest.productVariantId),
        })),
      };
    } else {
      if (!headerValues.purchaseOrderId) {
        form.setError('purchaseOrderId', { message: t('purchases.purchaseInvoices.purchaseOrder') });
        return;
      }
      const preparedLines = prepareOrderLines(
        invoiceableLines,
        drafts,
        (line) => lineTaxes.valueFor(line.purchaseOrderLineId, line.productVariantId),
        (line) => serviceAccount(line.purchaseOrderLineId, line.productVariantId),
      );
      if (!preparedLines) {
        setLinesError(t('purchases.purchaseInvoices.linesError'));
        return;
      }
      payload = { ...common, purchaseOrderId: headerValues.purchaseOrderId, lines: preparedLines };
    }

    if (submitIntent.current === 'post' && !(await confirmDialog(t('purchases.purchaseInvoices.postConfirm'))))
      return;

    try {
      const created = editing
        ? await updateInvoice.mutateAsync({ id: editing.id, input: payload })
        : await createInvoice.mutateAsync(payload);
      toast.success(t(editing ? 'purchases.purchaseInvoices.updateSuccess' : 'purchases.purchaseInvoices.createSuccess'));
      if (submitIntent.current === 'post') await actions.post(created.id, { confirm: false });
      navigate(`${PURCHASE_INVOICES_PATH}/${created.id}`, { replace: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t(editing ? 'purchases.purchaseInvoices.updateError' : 'purchases.purchaseInvoices.createError'));
    }
  }

  const loading = definitionsLoading || (directMode ? suppliersLoading : ordersLoading);
  const busy = createInvoice.isPending || updateInvoice.isPending || actions.isPending;
  const backTo = editing ? `${PURCHASE_INVOICES_PATH}/${editing.id}` : PURCHASE_INVOICES_PATH;

  // Nothing can be invoiced yet (no confirmed orders / no suppliers).
  const blocked = directMode ? hasSuppliers === false : invoiceableOrders.length === 0;

  const header = (
    <DocumentHeaderBar
      backTo={backTo}
      backLabel={t('documents.back')}
      eyebrow={t('purchases.tabs.purchaseInvoices')}
      title={editing ? t('purchases.purchaseInvoices.editInvoice', { number: editing.invoiceNumber }) : t('purchases.purchaseInvoices.newInvoice')}
      status={<Badge variant="neutral">{t('purchases.purchaseInvoices.status.draft')}</Badge>}
      actions={
        <>
          <Button variant="ghost" asChild>
            <Link to={backTo}>{t('common.cancel')}</Link>
          </Button>
          <Button
            type="submit"
            form="purchase-invoice-form"
            variant="outline"
            disabled={busy || loading || blocked}
            onClick={() => {
              submitIntent.current = 'draft';
            }}
          >
            {t('documents.saveDraft')}
          </Button>
          <Button
            type="submit"
            form="purchase-invoice-form"
            disabled={busy || loading || blocked}
            onClick={() => {
              submitIntent.current = 'post';
            }}
          >
            <CheckCircle2 />
            {t('documents.saveAndPost')}
          </Button>
        </>
      }
    />
  );

  if (loading) {
    return (
      <div className="flex flex-col">
        {header}
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  if (!directMode && invoiceableOrders.length === 0) {
    return (
      <div className="flex flex-col">
        {header}
        <EmptyState icon={<FileWarning />} title={t('purchases.purchaseInvoices.noInvoiceableOrders')} />
      </div>
    );
  }
  if (directMode && hasSuppliers === false) {
    return (
      <div className="flex flex-col">
        {header}
        <EmptyState
          icon={<FileWarning />}
          title={t('purchases.purchaseInvoices.noSuppliers')}
          action={
            <Button asChild>
              <Link to="/purchases/suppliers">{t('purchases.tabs.suppliers')}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {header}
      <Form {...form}>
        <form id="purchase-invoice-form" onSubmit={form.handleSubmit(onSubmit)}>
          <DocumentBody
            main={
              <>
                <div className="flex items-start gap-2.5 rounded-xl border border-info/20 bg-info-soft px-4 py-3 text-[13px] text-info">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {directMode
                      ? t('purchases.purchaseInvoices.directHint')
                      : t('purchases.purchaseInvoices.fromOrderHint')}
                  </span>
                </div>

                <SectionCard title={t('documents.info')}>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {directMode ? (
                      <FormField
                        control={form.control}
                        name="supplierId"
                        render={({ field }) => (
                          <FormItem className="sm:col-span-2">
                            <FormLabel>{t('purchases.purchaseInvoices.supplier')}</FormLabel>
                            <div className="grid gap-2 sm:grid-cols-[1fr_14rem]">
                              <SupplierPicker value={field.value ?? ''} onChange={(id) => field.onChange(id)} />
                              <PriceListSelect kind="purchase" value={priceListId} onChange={setPriceListId} currency={currency} />
                            </div>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    ) : (
                      <FormField
                        control={form.control}
                        name="purchaseOrderId"
                        render={({ field }) => (
                          <FormItem className="sm:col-span-2">
                            <FormLabel>{t('purchases.purchaseInvoices.purchaseOrder')}</FormLabel>
                            <Select onValueChange={field.onChange} value={field.value ?? ''} disabled={Boolean(editing)}>
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue placeholder={t('documents.selectPlaceholder')} />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                {invoiceableOrders.map((po) => (
                                  <SelectItem key={po.id} value={po.id}>
                                    {po.poNumber}
                                    {po.supplierName ? ` — ${po.supplierName}` : ''}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                    <FormField
                      control={form.control}
                      name="supplierInvoiceNumber"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('purchases.purchaseInvoices.supplierInvoiceNumber')}</FormLabel>
                          <FormControl>
                            <Input {...field} value={field.value ?? ''} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="invoiceDate"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('purchases.purchaseInvoices.invoiceDate')}</FormLabel>
                          <FormControl>
                            <Input type="date" {...field} value={field.value ?? ''} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="dueDate"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('purchases.purchaseInvoices.dueDate')}</FormLabel>
                          <FormControl>
                            <Input type="date" {...field} value={field.value ?? ''} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {needsWarehouse ? (
                      <FormField
                        control={form.control}
                        name="warehouseId"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('documents.warehouse')}</FormLabel>
                            <Select onValueChange={field.onChange} value={field.value ?? ''}>
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue placeholder={t('documents.selectPlaceholder')} />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                {(warehouses ?? []).map((w) => (
                                  <SelectItem key={w.id} value={w.id}>
                                    {w.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <FormDescription>{t('documents.warehouseHint')}</FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    ) : null}
                    <WhenTaxesInUse scope="purchases">
                      <FormField
                        control={form.control}
                        name="pricesIncludeTax"
                        render={({ field }) => (
                          <FormItem className="flex flex-row items-center gap-2 space-y-0 self-end pb-2">
                            <FormControl>
                              <Checkbox checked={field.value ?? false} onCheckedChange={(v) => field.onChange(v === true)} />
                            </FormControl>
                            <FormLabel className="!mt-0">{t('taxes.pricesIncludeTax')}</FormLabel>
                          </FormItem>
                        )}
                      />
                    </WhenTaxesInUse>
                  </div>
                </SectionCard>

                <SectionCard title={t('documents.lines')} flush>
                  {directMode ? (
                    <DirectLinesEditor
                      lines={directLines}
                      onChange={setDirectLines}
                      priceKind="purchase"
                      currency={currency}
                      receiveLots={needsWarehouse}
                      taxes={lineTaxes}
                      pricer={pricer}
                      discounts
                      priceHint={(line, setPrice) => (
                        <LastPurchasePrice
                          productVariantId={line.productVariantId}
                          unitOfMeasureId={line.unitOfMeasureId}
                          supplierId={selectedSupplierId}
                          currency={currency}
                          onUse={setPrice}
                        />
                      )}
                      lineExtra={(line) => accountPicker(line.key, line.productVariantId)}
                    />
                  ) : invoiceableLoading ? (
                    <div className="px-5 pb-5">
                      <Skeleton className="h-24 w-full" />
                    </div>
                  ) : (
                    <PurchaseInvoiceLineItemsEditor
                      invoiceableLines={invoiceableLines}
                      drafts={drafts}
                      onChange={setDrafts}
                      taxes={lineTaxes}
                      lineExtra={(line) => accountPicker(line.purchaseOrderLineId, line.productVariantId)}
                    />
                  )}
                  {linesError ? <p className="px-5 pb-4 text-sm text-destructive">{linesError}</p> : null}
                </SectionCard>

                {directMode ? (
                  <SectionCard title={t('purchases.discounts.documentTitle')}>
                    <DiscountFields value={discountDraft} onChange={setDiscountDraft} currency={currency} />
                  </SectionCard>
                ) : orderDiscount?.discountType ? (
                  <SectionCard title={t('purchases.discounts.documentTitle')}>
                    <p className="text-sm text-muted-foreground">
                      {t('purchases.discounts.fromOrder', {
                        discount:
                          orderDiscount.discountType === 'percentage'
                            ? `${orderDiscount.discountPercentage}%`
                            : formatAmount(orderDiscount.discountFixedAmount?.amountMinorUnits ?? '0'),
                      })}
                    </p>
                  </SectionCard>
                ) : null}

                <SectionCard>
                  <FormField
                    control={form.control}
                    name="notes"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('documents.notes')}</FormLabel>
                        <FormControl>
                          <Textarea rows={3} {...field} value={field.value ?? ''} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </SectionCard>

                {definitions && definitions.length > 0 ? (
                  <SectionCard title={t('purchases.purchaseInvoices.customFields')}>
                    <CustomFieldsFormSection definitions={definitions} />
                  </SectionCard>
                ) : null}
              </>
            }
            side={
              <TotalsPanel
                title={t('documents.summary')}
                rows={[
                  ...(supplier
                    ? [{ label: t('purchases.purchaseInvoices.supplier'), value: supplier.name }]
                    : []),
                  { label: t('documents.linesCount'), value: filledCount },
                  ...(afterDocumentDiscount !== subtotalMinor
                    ? [{ label: t('purchases.discounts.documentTitle'), value: formatAmount((subtotalMinor - afterDocumentDiscount).toString()) }]
                    : []),
                  ...taxTotalsRows(t, preview),
                ]}
                totalLabel={t('documents.estimatedTotal')}
                totalValue={formatAmount(preview.total)}
                currency={currency}
                footer={
                  <>
                    <Button
                      type="submit"
                      form="purchase-invoice-form"
                      size="lg"
                      disabled={busy}
                      onClick={() => {
                        submitIntent.current = 'post';
                      }}
                    >
                      {t('documents.saveAndPost')}
                    </Button>
                    <p className="text-center text-xs text-muted-foreground">{t('documents.estimateNote')}</p>
                  </>
                }
              />
            }
          />
        </form>
      </Form>
    </div>
  );
}
