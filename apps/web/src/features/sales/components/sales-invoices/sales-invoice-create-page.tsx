import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  createSalesInvoiceSchema,
  type CreateSalesInvoiceDto,
  type CreateSalesInvoiceLineDto,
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
  Label,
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
  useHasPermission,
} from '@erp-platform/ui';
import { CheckCircle2, FileWarning, Info } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../settings/queries';
import { useWarehouses } from '../../../inventory/api/warehouses/queries';
import { useMyVan } from '../../../inventory/api/vans/queries';
import { INV } from '../../../../lib/permissions';
import { useCustomer, useCustomerCreditCheck, useHasCustomers } from '../../api/customers/queries';
import { CreditLimitCallout, confirmCreditLimit, creditNeedsAttention, isCreditBlocked } from '../../lib/credit-limit';
import { useDocumentPriceList } from '../../api/price-lists/use-document-price-list';
import { PriceListSelect } from '../price-lists/price-list-select';
import { useVariantLookupMap } from '../../../inventory/api/products/queries';
import { useSalesOrders } from '../../api/sales-orders/queries';
import { useCreateSalesInvoice } from '../../api/sales-invoices/queries';
import {
  useSalesOrderInvoiceable,
  type InvoiceableSoLine,
} from '../../hooks/sales-invoices/use-sales-order-invoiceable';
import { ApiError } from '../../../../lib/api-client';
import { FEATURE_KEYS } from '../../../../lib/feature-keys';
import { decimalToMinorUnits } from '../../../../lib/money';
import { todayIso } from '../../../../lib/format-date';
import { Amount } from '../../../../components/amount';
import { DocumentPicker, type PickableDocument } from '../../../../components/document/document-picker';
import { CustomerPicker } from '../../lib/customer-picker';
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
  newDirectLine,
  parseDirectLines,
  previewDirectLineAmount,
  type DirectLineDraft,
} from '../../../../components/document/direct-lines-editor';
import {
  createEmptySalesInvoiceDrafts,
  previewSoLineAmount,
  SalesInvoiceLineItemsEditor,
  type SalesInvoiceLineDrafts,
} from './sales-invoice-line-items-editor';
import { SALES_INVOICES_PATH } from './sales-invoice-status';
import { useSalesInvoiceActions } from './use-sales-invoice-actions';
import { WhenTaxesInUse } from '../../../../components/taxes/when-taxes-in-use';
import { useSalesChannels } from '../../../sales-channels/api';
import { SalesRepSelect } from '../sales-reps/sales-rep-select';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { WhenFeature } from '../../../../components/feature/when-feature';
import { useNewDocumentDefaults } from '../../../../components/document/use-new-document-defaults';

const SALES_INVOICE_ENTITY_TYPE = 'sales_invoice';

/** Only rows with a positive quantityInvoiced are included (a partial invoice against a
 * sales order is normal); an invalid quantity (non-numeric, <= 0, or exceeding what's
 * remaining) on any touched row fails the whole submission rather than silently
 * dropping it. An empty unitPrice draft is omitted so the server falls back to the
 * sales order line's own price. */
function prepareOrderLines(
  invoiceableLines: InvoiceableSoLine[],
  drafts: SalesInvoiceLineDrafts,
  taxRuleIdsFor: (line: InvoiceableSoLine) => string[],
): CreateSalesInvoiceLineDto[] | null {
  const prepared: CreateSalesInvoiceLineDto[] = [];
  for (const line of invoiceableLines) {
    const draft = drafts[line.salesOrderLineId];
    if (!draft || draft.quantityInvoiced.trim() === '') continue;
    const quantityInvoiced = Number(draft.quantityInvoiced);
    if (!Number.isFinite(quantityInvoiced) || quantityInvoiced <= 0 || quantityInvoiced > line.remaining) {
      return null;
    }
    let unitPrice: CreateSalesInvoiceLineDto['unitPrice'];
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
      salesOrderLineId: line.salesOrderLineId,
      quantityInvoiced,
      unitPrice,
      taxRuleIds: taxRuleIdsFor(line),
      notes: draft.notes.trim() === '' ? undefined : draft.notes,
    });
  }
  return prepared.length > 0 ? prepared : null;
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type HeaderFormValues = Omit<CreateSalesInvoiceDto, 'lines' | 'directLines'>;

/**
 * New sales invoice — a full page (claude/ui-redesign-plan.md, Phase 3).
 *
 * Two creation paths, matching SalesInvoicesService.create():
 *  - Sales Orders enabled → invoice against a confirmed order (worksheet of its lines).
 *  - Sales Orders disabled → "direct" invoice: customer + free product lines; the
 *    backend creates the hidden order itself. The backend rejects the direct path when
 *    Sales Orders is on, so only one mode is ever offered.
 * When Deliveries is disabled the backend also needs a warehouse to move stock from.
 */
export function SalesInvoiceCreatePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedOrderId = searchParams.get('salesOrderId');
  const createInvoice = useCreateSalesInvoice();
  const actions = useSalesInvoiceActions();
  const salesOrdersEnabled = useHasFeature(FEATURE_KEYS.SALES_SALES_ORDERS);
  const deliveriesEnabled = useHasFeature(FEATURE_KEYS.SALES_DELIVERIES);
  // Migration 0158: a rep with a van sells on the spot from it — direct, from his van, whatever the switches say.
  const vansOn = useHasFeature(FEATURE_KEYS.SALES_VANS);
  const canUseVan = useHasPermission(INV.vanUse);
  const { data: myVan } = useMyVan(vansOn && canUseVan);
  const vanMode = Boolean(myVan);
  const directMode = !salesOrdersEnabled || vanMode;
  const needsWarehouse = !deliveriesEnabled || vanMode;

  const { data: salesOrders, isLoading: ordersLoading } = useSalesOrders();
  // Direct mode only needs to know there is a customer to pick (the picker searches the server, gap #59).
  const { data: hasCustomers, isLoading: customersLoading } = useHasCustomers();
  const { data: warehouses } = useWarehouses();
  const { data: definitions, isLoading: definitionsLoading } =
    useCustomFieldDefinitions(SALES_INVOICE_ENTITY_TYPE);

  const [drafts, setDrafts] = useState<SalesInvoiceLineDrafts>({});
  const [directLines, setDirectLines] = useState<DirectLineDraft[]>(() => [newDirectLine()]);
  const [linesError, setLinesError] = useState<string | null>(null);
  // A ref, not state: the clicked button sets it right before the form's submit
  // handler runs, and that handler must see the new value in the same tick.
  const submitIntent = useRef<'draft' | 'post'>('draft');

  // Only a confirmed sales order (any status past 'draft'/'cancelled') can be invoiced
  // — matches SalesInvoicesService.create()'s own check.
  const invoiceableOrders = useMemo(
    () => (salesOrders ?? []).filter((so) => so.status !== 'draft' && so.status !== 'cancelled'),
    [salesOrders],
  );
  const orderDocuments = useMemo<PickableDocument[]>(
    () =>
      invoiceableOrders.map((so) => ({
        id: so.id,
        number: so.soNumber,
        date: new Date(so.createdAt).toISOString(),
        party: so.customerName ?? null,
        amountMinorUnits: so.totalAmount?.amountMinorUnits ?? null,
        currency: so.totalAmount?.currency ?? so.currency,
      })),
    [invoiceableOrders],
  );

  const formSchema = useMemo(() => {
    // The form starts the ids it doesn't use as '' (an order on a direct invoice, a customer on an order's invoice):
    // '' means "not given" here, not an invalid id — otherwise the save silently failed validation.
    const optionalId = z.union([z.guid(), z.literal('')]).optional();
    const staticSchema = createSalesInvoiceSchema
      .omit({
        lines: true,
        directLines: true,
        customFields: true,
      })
      .extend({ salesOrderId: optionalId, customerId: optionalId, warehouseId: optionalId });
    if (!definitions) return staticSchema;
    return staticSchema.extend({ customFields: buildCustomFieldsSchema(definitions) });
  }, [definitions]);

  const form = useForm<HeaderFormValues>({
    resolver: zodResolver(formSchema as z.ZodType<HeaderFormValues, HeaderFormValues>),
    defaultValues: {
      salesOrderId: '',
      customerId: new URLSearchParams(window.location.search).get('customerId') ?? '',
      warehouseId: '',
      invoiceDate: todayIso(),
      dueDate: '',
      pricesIncludeTax: false,
      salesChannelId: null,
      externalReference: '',
      notes: '',
      customFields: {},
    },
  });
  useNewDocumentDefaults(form, { isNew: true, notesSetting: 'sales.defaultInvoiceNotes', prefillCustomer: directMode });
  const { data: salesChannels } = useSalesChannels();
  const activeChannels = (salesChannels ?? []).filter((c) => c.isActive);

  // Sensible defaults once the lists load.
  useEffect(() => {
    if (directMode || form.getValues('salesOrderId')) return;
    // ?salesOrderId= (from the sales order page) preselects that order.
    const requested = requestedOrderId ? invoiceableOrders.find((so) => so.id === requestedOrderId) : undefined;
    const initial = requested ?? invoiceableOrders[0];
    if (initial) form.setValue('salesOrderId', initial.id);
  }, [directMode, invoiceableOrders, requestedOrderId, form]);
  useEffect(() => {
    if (myVan) {
      form.setValue('warehouseId', myVan.warehouseId);
    } else if (needsWarehouse && !form.getValues('warehouseId') && warehouses?.[0]) {
      form.setValue('warehouseId', warehouses[0].id);
    }
  }, [needsWarehouse, warehouses, form, myVan]);

  const selectedSalesOrderId = form.watch('salesOrderId');
  const selectedCustomerId = form.watch('customerId');
  const invoiceDate = form.watch('invoiceDate');
  const { lines: invoiceableLines, isLoading: invoiceableLoading } = useSalesOrderInvoiceable(
    directMode ? null : selectedSalesOrderId,
  );

  const selectedOrder = invoiceableOrders.find((so) => so.id === selectedSalesOrderId);
  const { data: customer } = useCustomer((directMode ? selectedCustomerId : selectedOrder?.customerId) || null);
  const currency = directMode
    ? (customer?.defaultCurrency ?? '')
    : (selectedOrder?.currency ?? invoiceableLines[0]?.unitPrice.currency ?? '');
  const variants = useVariantLookupMap();
  const { priceListId, setPriceListId, pricer } = useDocumentPriceList<DirectLineDraft>({
    partyPriceListId: customer?.priceListId,
    partyId: directMode ? selectedCustomerId : null,
    currency,
    variants,
    setLines: setDirectLines,
    date: invoiceDate,
  });

  // Sales rep: follows the order's rep (else the customer's default) until picked by hand.
  const [salesRepId, setSalesRepId] = useState<string | null>(null);
  const [repTouched, setRepTouched] = useState(false);
  const defaultRep = (directMode ? null : selectedOrder?.salesRepId) ?? customer?.salesRepId ?? null;
  useEffect(() => {
    if (!repTouched) setSalesRepId(defaultRep);
  }, [repTouched, defaultRep]);

  // The invoicing worksheet's rows depend entirely on which sales order is selected —
  // reset the drafts whenever that changes, same as the delivering/returnable worksheets.
  useEffect(() => {
    setDrafts(createEmptySalesInvoiceDrafts(invoiceableLines));
  }, [selectedSalesOrderId, invoiceableLines.length]);

  // Due date follows the customer's payment terms unless the user already set one.
  useEffect(() => {
    if (customer?.paymentTermsDays != null && invoiceDate && !form.getFieldState('dueDate').isDirty) {
      form.setValue('dueDate', addDays(invoiceDate, customer.paymentTermsDays));
    }
  }, [customer, invoiceDate, form]);

  const lineTaxes = useLineTaxes('sales', customer?.withholdingTaxRuleId);
  const pricesIncludeTax = form.watch('pricesIncludeTax') ?? false;
  const previewLines = directMode
    ? directLines.map((line) => ({
        amountMinor: previewDirectLineAmount(line),
        taxRuleIds: line.productVariantId ? lineTaxes.valueFor(line.key, line.productVariantId) : [],
      }))
    : invoiceableLines.map((line) => ({
        amountMinor: previewSoLineAmount(line, drafts[line.salesOrderLineId]),
        taxRuleIds: lineTaxes.valueFor(line.salesOrderLineId, line.productVariantId),
      }));
  const filledCount = previewLines.filter((line) => line.amountMinor !== null).length;
  const preview = useDocumentTaxPreview(previewLines, pricesIncludeTax);

  // Credit limit (migration 0109): checked against the estimated total, settled 400 ms after typing stops.
  const [creditAmount, setCreditAmount] = useState('0');
  useEffect(() => {
    const timer = window.setTimeout(() => setCreditAmount(preview.total.startsWith('-') ? '0' : preview.total), 400);
    return () => window.clearTimeout(timer);
  }, [preview.total]);
  const { data: creditCheck } = useCustomerCreditCheck(customer?.id, creditAmount, currency || null);
  const creditBlocked = isCreditBlocked(creditCheck);

  async function onSubmit(headerValues: HeaderFormValues) {
    setLinesError(null);
    const common = {
      pricesIncludeTax: headerValues.pricesIncludeTax ?? false,
      invoiceDate: headerValues.invoiceDate || undefined,
      dueDate: headerValues.dueDate || undefined,
      notes: headerValues.notes || undefined,
      customFields: headerValues.customFields,
      warehouseId: needsWarehouse ? headerValues.warehouseId || undefined : undefined,
      salesChannelId: headerValues.salesChannelId || null,
      externalReference: headerValues.externalReference?.trim() || null,
      // Untouched: the server applies the order's / customer's rep itself.
      ...(repTouched ? { salesRepId } : {}),
    };

    let payload: CreateSalesInvoiceDto;
    if (directMode) {
      if (!headerValues.customerId) {
        form.setError('customerId', { message: t('sales.salesInvoices.customer') });
        return;
      }
      const parsed = parseDirectLines(directLines, currency);
      if (!parsed) {
        setLinesError(t('sales.salesInvoices.linesError'));
        return;
      }
      payload = {
        ...common,
        customerId: headerValues.customerId,
        directLines: parsed.map((line, index) => ({
          ...line,
          taxRuleIds: lineTaxes.valueFor(directLines[index]!.key, line.productVariantId),
        })),
      };
    } else {
      if (!headerValues.salesOrderId) {
        form.setError('salesOrderId', { message: t('sales.salesInvoices.salesOrder') });
        return;
      }
      const preparedLines = prepareOrderLines(invoiceableLines, drafts, (line) =>
        lineTaxes.valueFor(line.salesOrderLineId, line.productVariantId),
      );
      if (!preparedLines) {
        setLinesError(t('sales.salesInvoices.linesError'));
        return;
      }
      payload = { ...common, salesOrderId: headerValues.salesOrderId, lines: preparedLines };
    }

    let credit: { creditOverrideReason?: string } = {};
    if (submitIntent.current === 'post') {
      // Above the credit limit / with overdue invoices the credit prompt replaces the usual "post?" prompt.
      if (creditNeedsAttention(creditCheck)) {
        const answer = await confirmCreditLimit(creditCheck, t);
        if (!answer) return;
        credit = answer;
      } else if (!(await confirmDialog(t('sales.salesInvoices.postConfirm')))) {
        return;
      }
    }

    try {
      const created = await createInvoice.mutateAsync(payload);
      toast.success(t('sales.salesInvoices.createSuccess'));
      if (submitIntent.current === 'post') await actions.post(created.id, { confirm: false, ...credit });
      navigate(`${SALES_INVOICES_PATH}/${created.id}`, { replace: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('sales.salesInvoices.createError'));
    }
  }

  // Ctrl/⌘+S saves as a draft.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        submitIntent.current = 'draft';
        void form.handleSubmit(onSubmit)();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const loading = definitionsLoading || (directMode ? customersLoading : ordersLoading);
  const busy = createInvoice.isPending || actions.isPending;

  // Nothing can be invoiced yet (no confirmed orders / no customers).
  const blocked = directMode ? hasCustomers === false : invoiceableOrders.length === 0;

  const header = (
    <DocumentHeaderBar
      backTo={SALES_INVOICES_PATH}
      backLabel={t('documents.back')}
      eyebrow={t('sales.tabs.salesInvoices')}
      title={t('sales.salesInvoices.newInvoice')}
      status={<Badge variant="neutral">{t('sales.salesInvoices.status.draft')}</Badge>}
      actions={
        <>
          <Button variant="ghost" asChild>
            <Link to={SALES_INVOICES_PATH}>{t('common.cancel')}</Link>
          </Button>
          <Button
            type="submit"
            form="sales-invoice-form"
            variant="outline"
            disabled={busy || loading || blocked}
            title="Ctrl+S"
            onClick={() => {
              submitIntent.current = 'draft';
            }}
          >
            {t('documents.saveDraft')}
          </Button>
          <Button
            type="submit"
            form="sales-invoice-form"
            disabled={busy || loading || blocked || creditBlocked}
            title={creditBlocked ? t('sales.creditLimit.blockedHint') : undefined}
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
        <EmptyState icon={<FileWarning />} title={t('sales.salesInvoices.noInvoiceableOrders')} />
      </div>
    );
  }
  if (directMode && hasCustomers === false) {
    return (
      <div className="flex flex-col">
        {header}
        <EmptyState
          icon={<FileWarning />}
          title={t('sales.salesInvoices.noCustomers')}
          action={
            <Button asChild>
              <Link to="/sales/customers">{t('sales.tabs.customers')}</Link>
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
        <form id="sales-invoice-form" onSubmit={form.handleSubmit(onSubmit)}>
          <DocumentBody
            main={
              <>
                <CreditLimitCallout check={creditCheck} />
                <div className="flex items-start gap-2.5 rounded-xl border border-info/20 bg-info-soft px-4 py-3 text-[13px] text-info">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {vanMode
                      ? t('vans.sale.vanHint', { van: myVan?.warehouseName ?? '' })
                      : directMode
                        ? t('sales.salesInvoices.directHint')
                        : t('sales.salesInvoices.fromOrderHint')}
                  </span>
                </div>

                <SectionCard title={t('documents.info')}>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {directMode ? (
                      <FormField
                        control={form.control}
                        name="customerId"
                        render={({ field }) => (
                          <FormItem className="sm:col-span-2">
                            <FormLabel>{t('sales.salesInvoices.customer')}</FormLabel>
                            <CustomerPicker value={field.value ?? ''} onChange={(customerId) => field.onChange(customerId)} />
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    ) : (
                      <FormField
                        control={form.control}
                        name="salesOrderId"
                        render={({ field }) => (
                          <FormItem className="sm:col-span-2">
                            <FormLabel>{t('sales.salesInvoices.salesOrder')}</FormLabel>
                            <DocumentPicker
                              documents={orderDocuments}
                              value={field.value ?? ''}
                              onChange={(orderId) => field.onChange(orderId)}
                            />
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                    {directMode ? (
                      <div className="grid gap-2">
                        <Label>{t('priceLists.field')}</Label>
                        <PriceListSelect value={priceListId} onChange={setPriceListId} currency={currency} />
                      </div>
                    ) : null}
                    <WhenFeature feature="sales.reps">
                      <div className="grid content-start gap-2">
                        <Label>{t('salesReps.field')}</Label>
                        {myVan ? (
                          // A van sale always counts for the van's rep (the server sets it).
                          <Input value={myVan.salesRepName} disabled />
                        ) : (
                          <SalesRepSelect
                            value={salesRepId}
                            onChange={(id) => {
                              setRepTouched(true);
                              setSalesRepId(id);
                            }}
                          />
                        )}
                      </div>
                    </WhenFeature>
                    {activeChannels.length > 0 ? (
                      <>
                        <FormField
                          control={form.control}
                          name="salesChannelId"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>{t('sales.salesInvoices.channel')}</FormLabel>
                              <Select
                                value={field.value ?? '__direct__'}
                                onValueChange={(value) => {
                                  const channel = activeChannels.find((c) => c.id === value);
                                  field.onChange(channel ? channel.id : null);
                                  // A marketplace order is invoiced to the customer that stands for the platform.
                                  if (directMode && channel?.customerId) form.setValue('customerId', channel.customerId);
                                }}
                              >
                                <FormControl>
                                  <SelectTrigger>
                                    <SelectValue />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                  <SelectItem value="__direct__">{t('sales.salesInvoices.noChannel')}</SelectItem>
                                  {activeChannels.map((c) => (
                                    <SelectItem key={c.id} value={c.id}>
                                      {c.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                        {form.watch('salesChannelId') ? (
                          <FormField
                            control={form.control}
                            name="externalReference"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>{t('sales.salesInvoices.externalReference')}</FormLabel>
                                <FormControl>
                                  <Input dir="ltr" className="font-mono" {...field} value={field.value ?? ''} />
                                </FormControl>
                              </FormItem>
                            )}
                          />
                        ) : null}
                      </>
                    ) : null}
                    <FormField
                      control={form.control}
                      name="invoiceDate"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('sales.salesInvoices.invoiceDate')}</FormLabel>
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
                          <FormLabel>{t('sales.salesInvoices.dueDate')}</FormLabel>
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
                            <Select onValueChange={field.onChange} value={field.value ?? ''} disabled={vanMode}>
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
                            <FormDescription>{vanMode ? t('vans.sale.fromVanHint') : t('documents.warehouseHint')}</FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    ) : null}
                    <WhenTaxesInUse scope="sales">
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
                      priceKind="sale"
                      currency={currency}
                      taxes={lineTaxes}
                      pricer={pricer}
                    />
                  ) : invoiceableLoading ? (
                    <div className="px-5 pb-5">
                      <Skeleton className="h-24 w-full" />
                    </div>
                  ) : (
                    <SalesInvoiceLineItemsEditor
                      invoiceableLines={invoiceableLines}
                      drafts={drafts}
                      onChange={setDrafts}
                      taxes={lineTaxes}
                    />
                  )}
                  {linesError ? <p className="px-5 pb-4 text-sm text-destructive">{linesError}</p> : null}
                </SectionCard>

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
                  <SectionCard title={t('sales.salesInvoices.customFields')}>
                    <CustomFieldsFormSection definitions={definitions} />
                  </SectionCard>
                ) : null}
              </>
            }
            side={
              <TotalsPanel
                title={t('documents.summary')}
                rows={[
                  ...(customer ? [{ label: t('sales.salesInvoices.customer'), value: customer.name }] : []),
                  { label: t('documents.linesCount'), value: filledCount },
                  ...taxTotalsRows(t, preview),
                ]}
                totalLabel={t('documents.estimatedTotal')}
                totalValue={<Amount value={preview.total} hideCurrency />}
                currency={currency}
                footer={
                  <>
                    <Button
                      type="submit"
                      form="sales-invoice-form"
                      size="lg"
                      disabled={busy || creditBlocked}
                      title={creditBlocked ? t('sales.creditLimit.blockedHint') : undefined}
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
