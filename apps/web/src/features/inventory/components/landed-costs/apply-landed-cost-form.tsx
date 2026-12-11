import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { LandedCostAllocationMethodDto, StockMovementDto } from '@erp-platform/contracts';
import {
  Button,
  Checkbox,
  Combobox,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  toast,
} from '@erp-platform/ui';

import { ProductVariantPicker } from '../../../../components/product/product-variant-picker';
import { useWarehouseLocations, useWarehouses } from '../../api/warehouses/queries';
import { STOCK_MOVEMENTS_KEY } from '../../api/stock/queries';
import { useDocumentPage } from '../../../../components/list/server-document-list';
import { useApplyLandedCost, useLandedCostSetup, useLandedCostSourceLines } from '../../api/landed-costs/queries';
import { useTenantSettings } from '../../../settings/queries';
import { ApiError } from '../../../../lib/api-client';
import { DocumentReference } from '../document-reference';
import { decimalToMinorUnits, formatMoney, minorUnitsToDecimalString } from '../../../../lib/money';
import { useVariantIndex } from '../../../../components/product/use-variant-index';
import { useLocationLookups } from '../../api/warehouses/queries';

/**
 * Plain controlled state, not react-hook-form + zodResolver: the movement-selection checklist
 * (a dynamic list of candidate stock movements fetched from filters, with a Set<string> of
 * selected ids) and the cascading product/warehouse filters make this form's shape too dynamic
 * to safely register against one static Zod schema without a working `tsc` in this session (see
 * project docs). The backend's `applyLandedCostSchema` remains the source of truth for validation;
 * a rejected request surfaces the backend's own error message via ApiError. Only movements with
 * movementType 'in' and a recorded unitCost are eligible (enforced server-side by
 * LandedCostsService.fetchEligibleMovement) — filtered client-side here so the picker only shows
 * choices that will actually be accepted.
 */
export function ApplyLandedCostForm({ onDone }: { onDone: (landedCostId: string) => void }) {
  const { t } = useTranslation();
  const applyLandedCost = useApplyLandedCost();
  const { data: tenantSettings } = useTenantSettings();
  const variantIndex = useVariantIndex();
  const { warehouseById, locationById } = useLocationLookups();

  const [totalCost, setTotalCost] = useState('');
  const [allocationMethod, setAllocationMethod] = useState<LandedCostAllocationMethodDto>('by_value');
  const [filterVariantId, setFilterVariantId] = useState<string | undefined>();
  const [filterWarehouseId, setFilterWarehouseId] = useState<string | undefined>();
  const [filterLocationId, setFilterLocationId] = useState<string | undefined>();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [referenceType, setReferenceType] = useState('');
  const [referenceId, setReferenceId] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Accounting review A2 (migration 0169): the freight / customs bill line the cost comes from — Accounting then
  // credits that line's account, so bill and cost net out. Opened from a bill's line, it comes in ?sourceLine=.
  const [searchParams] = useSearchParams();
  const [sourceLineId, setSourceLineId] = useState<string | null>(searchParams.get('sourceLine'));
  const { data: sourceLines } = useLandedCostSourceLines();
  const { data: setup } = useLandedCostSetup();
  const openSourceLines = useMemo(
    () => (sourceLines ?? []).filter((line) => BigInt(line.remainingAmount.amountMinorUnits) > 0n || line.purchaseInvoiceLineId === sourceLineId),
    [sourceLines, sourceLineId],
  );
  const sourceLine = openSourceLines.find((line) => line.purchaseInvoiceLineId === sourceLineId);
  // Picking a line fills the total with what is left of it (still editable, never above it — the server checks).
  useEffect(() => {
    if (sourceLine) setTotalCost(minorUnitsToDecimalString(sourceLine.remainingAmount.amountMinorUnits));
  }, [sourceLine]);

  const { data: warehouses } = useWarehouses();
  const { data: locations } = useWarehouseLocations(filterWarehouseId);

  // The newest 100 receipts ('in') of the filtered ledger page (gap #59).
  const { data: movementPage } = useDocumentPage<StockMovementDto>(
    STOCK_MOVEMENTS_KEY,
    '/stock/movements',
    { productVariantId: filterVariantId, warehouseId: filterWarehouseId, locationId: filterLocationId, status: 'in' },
    { limit: 100, offset: 0 },
  );
  const eligibleMovements = useMemo(
    () => (movementPage?.items ?? []).filter((m) => m.movementType === 'in' && m.unitCost !== null),
    [movementPage],
  );

  const allSelected = eligibleMovements.length > 0 && eligibleMovements.every((m) => selectedIds.has(m.id));
  function toggleAll() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const m of eligibleMovements) {
        if (allSelected) next.delete(m.id);
        else next.add(m.id);
      }
      return next;
    });
  }

  function toggleMovement(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!totalCost || selectedIds.size === 0) {
      setError(t('inventory.stock.fillRequiredFields'));
      return;
    }
    try {
      const applied = await applyLandedCost.mutateAsync({
        totalCost: { amountMinorUnits: decimalToMinorUnits(totalCost), currency: tenantSettings?.currencyCode ?? 'EGP' },
        allocationMethod,
        stockMovementIds: Array.from(selectedIds),
        referenceType: referenceType || undefined,
        referenceId: referenceId || undefined,
        notes: notes || undefined,
        sourcePurchaseInvoiceLineId: sourceLineId,
      });
      toast.success(t('inventory.landedCosts.applySuccess'));
      onDone(applied.id);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('inventory.landedCosts.applyError'));
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-4">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="grid gap-1.5">
        <label className="text-sm font-medium">{t('inventory.landedCosts.sourceLine')}</label>
        <div className="flex gap-2">
          <Combobox
            items={openSourceLines}
            value={sourceLineId}
            onValueChange={(id) => setSourceLineId(id)}
            getValue={(line) => line.purchaseInvoiceLineId}
            getLabel={(line) =>
              `${line.invoiceNumber} — ${variantIndex.get(line.productVariantId)?.productName ?? ''} — ${t('inventory.landedCosts.sourceRemaining')} ${formatMoney(line.remainingAmount.amountMinorUnits, line.remainingAmount.currency)}`
            }
            placeholder={t('inventory.landedCosts.sourceLineNone')}
            searchPlaceholder={t('common.search')}
            emptyText={t('common.noResults')}
          />
          {sourceLineId ? (
            <Button type="button" variant="outline" onClick={() => setSourceLineId(null)}>
              {t('inventory.landedCosts.sourceLineClear')}
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">{t('inventory.landedCosts.sourceLineHint')}</p>
        {!sourceLineId && setup && !setup.clearingAccountConfigured ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
            {t('inventory.landedCosts.noClearingAccountWarning')}
          </p>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <label className="text-sm font-medium">{t('inventory.landedCosts.totalCost')}</label>
          <Input inputMode="decimal" placeholder="0.00" value={totalCost} onChange={(e) => setTotalCost(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <label className="text-sm font-medium">{t('inventory.landedCosts.allocationMethod')}</label>
          <Select value={allocationMethod} onValueChange={(v) => setAllocationMethod(v as LandedCostAllocationMethodDto)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="by_value">{t('inventory.landedCosts.byValue')}</SelectItem>
              <SelectItem value="by_quantity">{t('inventory.landedCosts.byQuantity')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid gap-2 rounded-md border p-3">
        <p className="text-sm font-medium">{t('inventory.landedCosts.selectMovements')}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="grid gap-1.5 sm:col-span-2">
            <label className="text-sm font-medium">{t('inventory.stock.product')}</label>
            <ProductVariantPicker
              value={filterVariantId}
              activeOnly={false}
              onChange={(id) => setFilterVariantId(id)}
            />
          </div>
          <div className="grid gap-1.5">
            <label className="text-sm font-medium">{t('inventory.stock.warehouse')}</label>
            <Select
              value={filterWarehouseId}
              onValueChange={(id) => {
                setFilterWarehouseId(id);
                setFilterLocationId(undefined);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder={t('inventory.stock.selectWarehouse')} />
              </SelectTrigger>
              <SelectContent>
                {(warehouses ?? []).map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <label className="text-sm font-medium">{t('inventory.stock.location')}</label>
            <Select value={filterLocationId} onValueChange={setFilterLocationId} disabled={!filterWarehouseId}>
              <SelectTrigger>
                <SelectValue placeholder={t('inventory.stock.selectLocation')} />
              </SelectTrigger>
              <SelectContent>
                {(locations ?? []).map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="max-h-96 overflow-y-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allSelected}
                    onCheckedChange={toggleAll}
                    disabled={eligibleMovements.length === 0}
                    aria-label={t('common.selectAll')}
                  />
                </TableHead>
                <TableHead>{t('inventory.stock.date')}</TableHead>
                <TableHead>{t('inventory.stock.reference')}</TableHead>
                <TableHead>{t('inventory.stock.product')}</TableHead>
                <TableHead>{t('inventory.stock.location')}</TableHead>
                <TableHead>{t('inventory.stock.quantity')}</TableHead>
                <TableHead>{t('inventory.stock.unitCost')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {eligibleMovements.map((m) => (
                <TableRow key={m.id} className="cursor-pointer" onClick={() => toggleMovement(m.id)}>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={selectedIds.has(m.id)} onCheckedChange={() => toggleMovement(m.id)} />
                  </TableCell>
                  <TableCell>{new Date(m.createdAt).toLocaleDateString('ar-EG')}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {m.referenceType ? <DocumentReference {...m} /> : '—'}
                  </TableCell>
                  <TableCell>
                    {variantIndex.get(m.productVariantId)?.productName ?? '—'} ({variantIndex.get(m.productVariantId)?.sku ?? '—'})
                  </TableCell>
                  <TableCell>
                    {warehouseById.get(m.warehouseId)?.name ?? '—'} / {locationById.get(m.locationId)?.name ?? '—'}
                  </TableCell>
                  <TableCell>{m.quantity}</TableCell>
                  <TableCell>{m.unitCost ? formatMoney(m.unitCost.amountMinorUnits, m.unitCost.currency) : '—'}</TableCell>
                </TableRow>
              ))}
              {eligibleMovements.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-6 text-center text-muted-foreground">
                    {t('common.noResults')}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
        <p className="text-xs text-muted-foreground">
          {t('inventory.landedCosts.selectedCount', { count: selectedIds.size })}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <label className="text-sm font-medium">{t('inventory.landedCosts.referenceTypeOptional')}</label>
          <Input value={referenceType} onChange={(e) => setReferenceType(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <label className="text-sm font-medium">{t('inventory.landedCosts.referenceIdOptional')}</label>
          <Input value={referenceId} onChange={(e) => setReferenceId(e.target.value)} />
        </div>
      </div>
      <div className="grid gap-1.5">
        <label className="text-sm font-medium">{t('inventory.stock.notesOptional')}</label>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={applyLandedCost.isPending}>
          {t('inventory.landedCosts.apply')}
        </Button>
      </div>
    </form>
  );
}
