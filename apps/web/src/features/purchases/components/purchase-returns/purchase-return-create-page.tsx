import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  createPurchaseReturnSchema,
  type CreatePurchaseReturnDto,
  type CreatePurchaseReturnLineDto,
  type PurchaseReturnWithLinesDto,
  type ReturnLotDto,
} from '@erp-platform/contracts';
import {
  Badge,
  buildCustomFieldsSchema,
  Button,
  CustomFieldsFormSection,
  Form,
  FormControl,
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  toast,
} from '@erp-platform/ui';
import { CheckCircle2, Info, Plus, Trash2 } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../settings/queries';
import { useWarehouses } from '../../../inventory/api/warehouses/queries';
import { useVariantLookupMap } from '../../../inventory/api/products/queries';
import { usePurchaseInvoice } from '../../api/purchase-invoices/queries';
import { useGoodsReceipt } from '../../api/goods-receipts/queries';
import { useSupplier } from '../../api/suppliers/queries';
import {
  useConfirmPurchaseReturn,
  useCreatePurchaseReturn,
  usePurchaseReturnable,
  useUpdatePurchaseReturn,
} from '../../api/purchase-returns/queries';
import { SupplierPicker } from '../../lib/supplier-picker';
import { ApiError } from '../../../../lib/api-client';
import { toWesternDigits } from '../../../../lib/search-normalize';
import { useSaveShortcut } from '../../../../lib/use-save-shortcut';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { DocumentBody, DocumentHeaderBar, SectionCard, TotalsPanel } from '../../../../components/document/document-layout';
import { ProductVariantPicker } from '../../../../components/product/product-variant-picker';
import { LineUnitSelect } from '../../../../components/product/unit-select';
import { defaultUnitId } from '../../../../components/product/variant-search';
import { DeliveryLotsPicker } from '../../../../components/document/lot-entry';
import { documentNumberLabel } from '../../../../lib/document-number';
import { PURCHASE_RETURNS_PATH, purchaseReturnStatusLabelKey } from './purchase-return-status';

const PURCHASE_RETURN_ENTITY_TYPE = 'purchase_return';

type HeaderFormValues = Omit<CreatePurchaseReturnDto, 'lines' | 'sourcePurchaseInvoiceId' | 'goodsReceiptId' | 'sourceLocation'>;

/** One item going back, as typed: the server spreads it over the supplier's receipts (gap #72). */
interface ReturnLineDraft {
  key: string;
  productVariantId: string;
  unitOfMeasureId: string | null;
  quantity: string;
  reason: string;
  lots: ReturnLotDto[];
}

let keySeq = 0;
function newLine(patch: Partial<ReturnLineDraft> = {}): ReturnLineDraft {
  keySeq += 1;
  return { key: `rl-${Date.now()}-${keySeq}`, productVariantId: '', unitOfMeasureId: null, quantity: '', reason: '', lots: [], ...patch };
}

/**
 * A saved draft's lines back as editor rows. A typed line may have been spread over several receipt lines: rows of
 * the same item, unit and reason are joined again (quantities and lots summed).
 */
function linesOf(saved: PurchaseReturnWithLinesDto): ReturnLineDraft[] {
  const rows = new Map<string, ReturnLineDraft>();
  for (const line of saved.lines) {
    const key = `${line.productVariantId}|${line.unitOfMeasureId ?? ''}|${line.reason ?? ''}`;
    const row = rows.get(key);
    if (!row) {
      rows.set(key, newLine({ productVariantId: line.productVariantId, unitOfMeasureId: line.unitOfMeasureId, quantity: String(line.quantityReturned), reason: line.reason ?? '', lots: [...line.lots] }));
      continue;
    }
    row.quantity = String(Math.round((Number(row.quantity) + line.quantityReturned) * 10_000) / 10_000);
    for (const lot of line.lots) {
      const same = row.lots.find((existing) => existing.lotNumber === lot.lotNumber);
      if (same) same.quantity = Math.round((same.quantity + lot.quantity) * 10_000) / 10_000;
      else row.lots.push({ ...lot });
    }
  }
  return [...rows.values()];
}

/**
 * New / edit purchase return (gap #72): /purchases/purchase-returns/new[?invoiceId= | ?goodsReceiptId=] and
 * /purchases/purchase-returns/:id/edit. Pick the supplier and the warehouse the goods leave from, then items and
 * quantities (lots / serials optional, serials required); confirming issues a debit note for the invoiced part.
 * From an invoice or a receipt, only its goods are returned and its lines are filled in.
 */
export function PurchaseReturnCreatePage({ editing }: { editing?: PurchaseReturnWithLinesDto } = {}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const createReturn = useCreatePurchaseReturn();
  const updateReturn = useUpdatePurchaseReturn();
  const confirmReturn = useConfirmPurchaseReturn();
  const variants = useVariantLookupMap();
  const { data: warehouses } = useWarehouses();
  const { data: definitions, isLoading: definitionsLoading } = useCustomFieldDefinitions(PURCHASE_RETURN_ENTITY_TYPE);

  // Where the goods come from: an invoice, a receipt, or (default) the supplier.
  const invoiceId = editing ? (editing.sourcePurchaseInvoiceId ?? null) : params.get('invoiceId');
  // A saved draft reopens on its supplier (or its invoice); a receipt only narrows a new return.
  const receiptId = editing ? null : params.get('goodsReceiptId');
  const { data: invoice } = usePurchaseInvoice(invoiceId);
  const { data: receipt } = useGoodsReceipt(receiptId);

  const [lines, setLines] = useState<ReturnLineDraft[]>(() => (editing ? linesOf(editing) : [newLine()]));
  const [linesError, setLinesError] = useState<string | null>(null);
  // Gap #88: the goods leave sellable stock, or the damaged location (expired goods back to the maker).
  const [sourceLocation, setSourceLocation] = useState<'stock' | 'damaged'>(editing?.sourceLocation ?? 'stock');
  const submitIntent = useRef<'draft' | 'confirm'>('draft');

  const formSchema = useMemo(() => {
    const optionalId = z.union([z.guid(), z.literal('')]).optional();
    const staticSchema = createPurchaseReturnSchema
      .omit({ lines: true, customFields: true, sourcePurchaseInvoiceId: true, goodsReceiptId: true })
      .extend({ supplierId: optionalId, warehouseId: optionalId });
    if (!definitions) return staticSchema;
    return staticSchema.extend({ customFields: buildCustomFieldsSchema(definitions) });
  }, [definitions]);

  const form = useForm<HeaderFormValues>({
    resolver: zodResolver(formSchema as z.ZodType<HeaderFormValues, HeaderFormValues>),
    defaultValues: {
      supplierId: editing?.supplierId ?? '',
      warehouseId: editing?.warehouseId ?? '',
      returnDate: editing?.returnDate ?? new Date().toLocaleDateString('en-CA'),
      notes: editing?.notes ?? '',
      customFields: editing?.customFields ?? {},
    },
  });

  // From an invoice / a receipt: its supplier, its warehouse, and its lines (once).
  const prefilled = useRef(Boolean(editing));
  useEffect(() => {
    if (invoice?.source && !form.getValues('supplierId')) form.setValue('supplierId', invoice.source.supplierId);
    if (invoice?.source?.warehouseId && !form.getValues('warehouseId')) form.setValue('warehouseId', invoice.source.warehouseId);
    if (invoice && !prefilled.current) {
      prefilled.current = true;
      setLines(invoice.lines.map((line) => newLine({ productVariantId: line.productVariantId, unitOfMeasureId: line.unitOfMeasureId, quantity: String(line.quantityInvoiced) })));
    }
  }, [invoice, form]);
  useEffect(() => {
    if (receipt && !form.getValues('warehouseId')) form.setValue('warehouseId', receipt.warehouseId);
    if (receipt && !prefilled.current) {
      prefilled.current = true;
      setLines(receipt.lines.map((line) => newLine({ productVariantId: line.productVariantId, unitOfMeasureId: line.unitOfMeasureId ?? null, quantity: String(line.quantityReceived) })));
    }
  }, [receipt, form]);
  // One warehouse only: take it.
  useEffect(() => {
    if (!form.getValues('warehouseId') && warehouses?.length === 1) form.setValue('warehouseId', warehouses[0]!.id);
  }, [warehouses, form]);

  const supplierId = form.watch('supplierId');
  const warehouseId = form.watch('warehouseId');
  const { data: supplier } = useSupplier(supplierId || null);
  const { data: returnable } = usePurchaseReturnable(
    invoiceId
      ? { sourcePurchaseInvoiceId: invoiceId, warehouseId: warehouseId || undefined }
      : receiptId
        ? { goodsReceiptId: receiptId }
        : { supplierId: supplierId || undefined, warehouseId: warehouseId || undefined },
  );
  // What this draft holds now counts as returnable again while it is edited (only confirmed returns are taken).
  const returnableBase = useMemo(() => new Map((returnable ?? []).map((item) => [item.productVariantId, item.returnableBase])), [returnable]);

  const factorOf = (line: ReturnLineDraft) =>
    line.unitOfMeasureId ? (variants.get(line.productVariantId)?.units.find((unit) => unit.unitOfMeasureId === line.unitOfMeasureId)?.factor ?? 1) : 1;

  function update(key: string, patch: Partial<ReturnLineDraft>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function prepareLines(): CreatePurchaseReturnLineDto[] | null {
    const prepared: CreatePurchaseReturnLineDto[] = [];
    for (const line of lines) {
      if (!line.productVariantId && line.quantity.trim() === '') continue;
      const quantity = Number(toWesternDigits(line.quantity));
      if (!line.productVariantId || !Number.isFinite(quantity) || quantity <= 0) return null;
      prepared.push({
        productVariantId: line.productVariantId,
        unitOfMeasureId: line.unitOfMeasureId,
        quantity,
        reason: line.reason.trim() || undefined,
        ...(line.lots.length > 0 ? { lots: line.lots } : {}),
      });
    }
    return prepared.length > 0 ? prepared : null;
  }

  async function onSubmit(values: HeaderFormValues) {
    setLinesError(null);
    if (!invoiceId && !receiptId && !values.supplierId) {
      form.setError('supplierId', { message: t('purchases.purchaseReturns.supplierRequired') });
      return;
    }
    if (!invoiceId && !values.warehouseId) {
      form.setError('warehouseId', { message: t('purchases.purchaseReturns.warehouseRequired') });
      return;
    }
    const prepared = prepareLines();
    if (!prepared) {
      setLinesError(t('purchases.purchaseReturns.linesError'));
      return;
    }
    const payload: CreatePurchaseReturnDto = {
      ...(invoiceId ? { sourcePurchaseInvoiceId: invoiceId } : receiptId ? { goodsReceiptId: receiptId } : { supplierId: values.supplierId }),
      ...(invoiceId && values.warehouseId ? { warehouseId: values.warehouseId } : {}),
      ...(!invoiceId && !receiptId ? { warehouseId: values.warehouseId } : {}),
      returnDate: values.returnDate || undefined,
      notes: values.notes || undefined,
      customFields: values.customFields,
      sourceLocation,
      lines: prepared,
    };
    if (submitIntent.current === 'confirm' && !(await confirmDialog(t('purchases.purchaseReturns.confirmConfirm')))) return;
    try {
      const saved = editing ? await updateReturn.mutateAsync({ id: editing.id, input: payload }) : await createReturn.mutateAsync(payload);
      toast.success(t(editing ? 'purchases.purchaseReturns.updateSuccess' : 'purchases.purchaseReturns.createSuccess'));
      if (submitIntent.current === 'confirm') {
        await confirmReturn.mutateAsync(saved.id);
        toast.success(t('purchases.purchaseReturns.confirmSuccess'));
      }
      navigate(`${PURCHASE_RETURNS_PATH}/${saved.id}`, { replace: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('purchases.purchaseReturns.createError'));
    }
  }

  const busy = createReturn.isPending || updateReturn.isPending || confirmReturn.isPending;
  useSaveShortcut(() => {
    submitIntent.current = 'draft';
    void form.handleSubmit(onSubmit)();
  }, busy);

  if (definitionsLoading) return <Skeleton className="h-96 w-full rounded-xl" />;

  const fixedSupplier = Boolean(invoiceId || receiptId);
  const filled = lines.filter((line) => line.productVariantId && Number(toWesternDigits(line.quantity)) > 0);
  const quantityTotal = filled.reduce((sum, line) => sum + Number(toWesternDigits(line.quantity)), 0);
  const backTo = editing ? `${PURCHASE_RETURNS_PATH}/${editing.id}` : PURCHASE_RETURNS_PATH;

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)}>
        <DocumentHeaderBar
          backTo={backTo}
          backLabel={t('documents.back')}
          eyebrow={t('purchases.tabs.purchaseReturns')}
          title={editing ? t('purchases.purchaseReturns.editReturn', { number: documentNumberLabel(editing.returnNumber, t) }) : t('purchases.purchaseReturns.newReturn')}
          status={<Badge variant="neutral">{t(purchaseReturnStatusLabelKey('draft'))}</Badge>}
          actions={
            <>
              <Button type="button" variant="ghost" onClick={() => navigate(backTo)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant="outline" disabled={busy} title="Ctrl+S" onClick={() => (submitIntent.current = 'draft')}>
                {t('documents.saveDraft')}
              </Button>
              <Button type="submit" disabled={busy} onClick={() => (submitIntent.current = 'confirm')}>
                <CheckCircle2 />
                {t('purchases.purchaseReturns.saveAndConfirm')}
              </Button>
            </>
          }
        />
        <DocumentBody
          main={
            <>
              {invoice || receipt ? (
                <div className="flex items-start gap-2.5 rounded-xl border border-info/20 bg-info-soft px-4 py-3 text-[13px] text-info">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {invoice
                      ? t('purchases.purchaseReturns.fromInvoiceHint', { number: documentNumberLabel(invoice.invoiceNumber, t) })
                      : t('purchases.purchaseReturns.fromReceiptHint', { number: receipt?.receiptNumber })}
                  </span>
                </div>
              ) : null}
              <SectionCard title={t('documents.info')}>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <FormField
                    control={form.control}
                    name="supplierId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('purchases.purchaseOrders.supplier')}</FormLabel>
                        {fixedSupplier ? (
                          <p className="pt-2 text-sm font-medium">{supplier?.name ?? '…'}</p>
                        ) : (
                          <SupplierPicker value={field.value ?? ''} onChange={(id) => field.onChange(id)} />
                        )}
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="warehouseId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('purchases.purchaseReturns.warehouse')}</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value ?? ''} disabled={Boolean(receiptId)}>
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
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormItem>
                    <FormLabel>{t('purchases.purchaseReturns.sourceLocation')}</FormLabel>
                    <Select value={sourceLocation} onValueChange={(value) => setSourceLocation(value as 'stock' | 'damaged')}>
                      <SelectTrigger aria-label={t('purchases.purchaseReturns.sourceLocation')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="stock">{t('purchases.purchaseReturns.fromStock')}</SelectItem>
                        <SelectItem value="damaged">{t('purchases.purchaseReturns.fromDamaged')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormItem>
                  <FormField
                    control={form.control}
                    name="returnDate"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('purchases.purchaseReturns.returnDate')}</FormLabel>
                        <FormControl>
                          <Input type="date" {...field} value={field.value ?? ''} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </SectionCard>

              <SectionCard title={t('documents.lines')} flush>
                <div className="overflow-x-auto">
                  <Table className="min-w-[720px]">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="w-10 text-center">#</TableHead>
                        <TableHead>{t('purchases.purchaseReturns.lineProduct')}</TableHead>
                        <TableHead className="w-28">{t('purchases.purchaseReturns.lineQuantityReturned')}</TableHead>
                        <TableHead className="w-32">{t('purchases.purchaseReturns.lineRemaining')}</TableHead>
                        <TableHead className="w-48">{t('purchases.purchaseReturns.lineReason')}</TableHead>
                        <TableHead className="w-12" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {lines.map((line, index) => {
                        const variant = variants.get(line.productVariantId);
                        const trackingType = variant?.trackingType ?? 'none';
                        const factor = factorOf(line);
                        const available = line.productVariantId ? (returnableBase.get(line.productVariantId) ?? 0) / factor : null;
                        const quantity = Number(toWesternDigits(line.quantity)) || 0;
                        return (
                          <Fragment key={line.key}>
                            <TableRow className={trackingType !== 'none' && warehouseId ? 'border-b-0' : undefined}>
                              <TableCell className="text-center text-muted-foreground">{index + 1}</TableCell>
                              <TableCell>
                                <div className="flex flex-col gap-1 py-1">
                                  <ProductVariantPicker
                                    className="h-9"
                                    value={line.productVariantId}
                                    onChange={(value, picked) => update(line.key, { productVariantId: value, unitOfMeasureId: defaultUnitId(picked, 'purchase'), lots: [] })}
                                  />
                                  <LineUnitSelect variant={variant} value={line.unitOfMeasureId} onChange={(unitOfMeasureId) => update(line.key, { unitOfMeasureId, lots: [] })} />
                                </div>
                              </TableCell>
                              <TableCell>
                                <Input
                                  className="h-9 text-end"
                                  inputMode="decimal"
                                  aria-label={t('purchases.purchaseReturns.lineQuantityReturned')}
                                  value={line.quantity}
                                  onChange={(e) => update(line.key, { quantity: e.target.value })}
                                />
                              </TableCell>
                              <TableCell className={available !== null && quantity > available + 1e-6 ? 'text-destructive tabular-nums' : 'text-muted-foreground tabular-nums'}>
                                {available === null ? '—' : Math.round(available * 10_000) / 10_000}
                              </TableCell>
                              <TableCell>
                                <Input
                                  className="h-9"
                                  aria-label={t('purchases.purchaseReturns.lineReason')}
                                  value={line.reason}
                                  onChange={(e) => update(line.key, { reason: e.target.value })}
                                />
                              </TableCell>
                              <TableCell>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  aria-label={t('common.delete')}
                                  onClick={() => setLines((current) => (current.length > 1 ? current.filter((other) => other.key !== line.key) : [newLine()]))}
                                >
                                  <Trash2 />
                                </Button>
                              </TableCell>
                            </TableRow>
                            {trackingType !== 'none' && warehouseId && line.productVariantId ? (
                              <TableRow className="hover:bg-transparent">
                                <TableCell />
                                <TableCell colSpan={5} className="pb-3">
                                  <DeliveryLotsPicker
                                    productVariantId={line.productVariantId}
                                    warehouseId={warehouseId}
                                    trackingType={trackingType}
                                    quantity={quantity}
                                    value={line.lots}
                                    onChange={(lots) => update(line.key, { lots })}
                                    unitFactor={factor}
                                    allowExpired
                                  />
                                </TableCell>
                              </TableRow>
                            ) : null}
                          </Fragment>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <div className="px-5 py-3">
                  <Button type="button" variant="secondary" size="sm" onClick={() => setLines((current) => [...current, newLine()])}>
                    <Plus />
                    {t('documents.addLine')}
                  </Button>
                </div>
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
                {definitions && definitions.length > 0 ? (
                  <div className="mt-4">
                    <CustomFieldsFormSection definitions={definitions} namePrefix="customFields" />
                  </div>
                ) : null}
              </SectionCard>
            </>
          }
          side={
            <TotalsPanel
              title={t('documents.summary')}
              rows={[
                ...(supplier ? [{ label: t('purchases.purchaseOrders.supplier'), value: supplier.name }] : []),
                { label: t('documents.linesCount'), value: filled.length },
              ]}
              totalLabel={t('documents.quantityTotal')}
              totalValue={<span className="tabular-nums">{quantityTotal}</span>}
              footer={
                <>
                  <Button type="submit" size="lg" disabled={busy} onClick={() => (submitIntent.current = 'draft')}>
                    {t('documents.saveDraft')}
                  </Button>
                  <p className="text-center text-xs text-muted-foreground">{t('purchases.purchaseReturns.spreadHint')}</p>
                  <p className="text-center text-xs text-muted-foreground">{t('purchases.purchaseReturns.debitNoteHint')}</p>
                </>
              }
            />
          }
        />
      </form>
    </Form>
  );
}
