import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { FileQuestion, Plus, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type {
  UpdateVanSettlementCountDto,
  VanSettlementDto,
  VanSettlementLineDto,
  VanSettlementStatusDto,
  VanSettlementSummaryDto,
  VanShortageTreatmentDto,
} from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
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
  toast,
  useHasPermission,
} from '@erp-platform/ui';

import { ApiError } from '../../../../lib/api-client';
import { INV } from '../../../../lib/permissions';
import { decimalToMinorUnits, formatMoney, minorUnitsToDecimalString } from '../../../../lib/money';
import { formatDate } from '../../../../lib/format-date';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { TreasurySelect } from '../../../../components/document/treasury-select';
import { VoidPaymentDialog } from '../../../../components/document/void-payment-dialog';
import { DocumentBody, DocumentHeaderBar, SectionCard } from '../../../../components/document/document-layout';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { SelectFilter } from '../../../../components/list/select-filter';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ProductVariantPicker } from '../../../../components/product/product-variant-picker';
import { variantDisplayName } from '../../../../components/product/variant-search';
import { useVariantLookupMap } from '../../api/products/queries';
import { useWarehouses } from '../../api/warehouses/queries';
import { useMyVan } from '../../api/vans/queries';
import {
  useCreateVanSettlement,
  useDeleteVanSettlement,
  useVanSettlement,
  useVanSettlementAction,
  useVanSettlementReview,
  VAN_SETTLEMENTS_KEY,
} from '../../api/vans/settlements';

export const VAN_SETTLEMENTS_PATH = '/inventory/van-settlements';
const STATUS_VARIANT: Record<VanSettlementStatusDto, 'warning' | 'success' | 'danger'> = { draft: 'warning', approved: 'success', voided: 'danger' };

function errorText(err: unknown, fallback: string) {
  return err instanceof ApiError ? err.message : fallback;
}

function round4(value: number) {
  return Math.round(value * 10_000) / 10_000;
}

/** A typed quantity: null when empty, NaN when not a number. */
function parseQuantity(text: string): number | null {
  const trimmed = text.trim().replace(/٫/g, '.');
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : Number.NaN;
}

function parseMinor(text: string): string | null {
  if (!text.trim()) return null;
  try {
    const minor = decimalToMinorUnits(text);
    return minor.startsWith('-') ? 'invalid' : minor;
  } catch {
    return 'invalid';
  }
}

// ── list ──────────────────────────────────────────────────────────────────

type SettlementTab = 'all' | VanSettlementStatusDto;
const SETTLEMENT_TABS: readonly SettlementTab[] = ['all', 'draft', 'approved', 'voided'];
const SETTLEMENT_FILTER_KEYS = ['van'] as const;

/**
 * تسويات المناديب, server-paged (gap #59): a rep sees his own van's, a supervisor every van's (filter by van); status
 * tabs with counts, date / branch filters, search by number / van / rep, totals (cash expected and shortages of the
 * non-voided ones), Excel export.
 */
export function VanSettlementsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isStaff = useHasPermission(INV.vanSettlementsManage);
  const { data: warehouses } = useWarehouses();
  const vans = useMemo(() => (warehouses ?? []).filter((warehouse) => warehouse.kind === 'van'), [warehouses]);
  const [creating, setCreating] = useState(false);
  const create = useCreateVanSettlement();

  async function newOwn() {
    try {
      const created = await create.mutateAsync({});
      navigate(`${VAN_SETTLEMENTS_PATH}/${created.id}`);
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  const columns = useMemo<ColumnDef<VanSettlementSummaryDto>[]>(
    () => [
      { id: 'number', header: t('vans.settlements.number'), cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.number}</span> },
      { id: 'date', header: t('vans.settlements.date'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.settlementDate)}</span> },
      { id: 'van', header: t('vans.settlements.van'), cell: ({ row }) => row.original.vanName },
      { id: 'rep', header: t('vans.settlements.rep'), cell: ({ row }) => row.original.salesRepName },
      {
        id: 'expected',
        header: () => <div className={AMOUNT_CELL}>{t('vans.settlements.cash.expected')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.cashExpectedMinorUnits} />
          </div>
        ),
      },
      {
        id: 'counted',
        header: () => <div className={AMOUNT_CELL}>{t('vans.settlements.cash.counted')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            {row.original.cashCountedMinorUnits === null ? <span className="text-muted-foreground">—</span> : <Amount value={row.original.cashCountedMinorUnits} />}
          </div>
        ),
      },
      {
        id: 'loan',
        header: () => <div className={AMOUNT_CELL}>{t('vans.settlements.loan')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.loanMinorUnits} zeroAsDash />
          </div>
        ),
      },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={STATUS_VARIANT[row.original.status]} dot>
            {t(`vans.settlements.statuses.${row.original.status}`)}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const newButton = isStaff ? (
    <Button onClick={() => setCreating(true)}>
      <Plus />
      {t('vans.settlements.new')}
    </Button>
  ) : (
    <Can permission={INV.vanUse}>
      <Button onClick={newOwn} disabled={create.isPending}>
        <Plus />
        {t('vans.settlements.new')}
      </Button>
    </Can>
  );

  return (
    <>
      <ServerDocumentList<VanSettlementSummaryDto, SettlementTab>
        title={t('vans.settlements.title')}
        description={t('vans.settlements.description')}
        newButton={newButton}
        path="/van-settlements"
        queryKey={VAN_SETTLEMENTS_KEY}
        tabs={SETTLEMENT_TABS}
        tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`vans.settlements.statuses.${tab}`))}
        branchColumn={false}
        extraFilterKeys={SETTLEMENT_FILTER_KEYS}
        extraQuery={(params) => ({ vanWarehouseId: params.get('van') ?? undefined })}
        toolbarExtra={({ params, update }) =>
          isStaff ? (
            <SelectFilter
              value={params.get('van')}
              onChange={(van) => update({ van })}
              options={vans}
              allLabel={t('vans.settlements.allVans')}
              label={t('vans.settlements.van')}
            />
          ) : null
        }
        columns={columns}
        searchPlaceholder={t('vans.settlements.search')}
        onRowClick={(row) => navigate(`${VAN_SETTLEMENTS_PATH}/${row.id}`)}
        empty={{ icon: <FileQuestion />, title: t('vans.settlements.empty'), description: t('vans.settlements.description') }}
        totals={{ count: (count) => t('list.count', { count }), outstanding: t('vans.settlements.shortages') }}
        exportSpec={{
          fileName: 'van-settlements',
          header: [
            t('vans.settlements.number'),
            t('vans.settlements.date'),
            t('vans.settlements.van'),
            t('vans.settlements.rep'),
            t('vans.settlements.cash.expected'),
            t('vans.settlements.cash.counted'),
            t('vans.settlements.loan'),
            t('common.status'),
          ],
          row: (row) => [
            row.number,
            row.settlementDate,
            row.vanName,
            row.salesRepName,
            Number(minorUnitsToDecimalString(row.cashExpectedMinorUnits)),
            row.cashCountedMinorUnits === null ? null : Number(minorUnitsToDecimalString(row.cashCountedMinorUnits)),
            Number(minorUnitsToDecimalString(row.loanMinorUnits)),
            t(`vans.settlements.statuses.${row.status}`),
          ],
        }}
      />
      {creating ? <NewSettlementDialog onClose={() => setCreating(false)} /> : null}
    </>
  );
}

/** Staff: pick the van to settle. */
function NewSettlementDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: warehouses } = useWarehouses();
  const vans = (warehouses ?? []).filter((warehouse) => warehouse.kind === 'van' && warehouse.isActive);
  const [vanId, setVanId] = useState<string>('');
  const create = useCreateVanSettlement();

  async function submit() {
    try {
      const created = await create.mutateAsync({ vanWarehouseId: vanId });
      navigate(`${VAN_SETTLEMENTS_PATH}/${created.id}`);
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('vans.settlements.new')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-2">
          <Label>{t('vans.settlements.van')}</Label>
          <Select value={vanId || undefined} onValueChange={setVanId}>
            <SelectTrigger>
              <SelectValue placeholder={t('vans.settlements.chooseVan')} />
            </SelectTrigger>
            <SelectContent>
              {vans.map((van) => (
                <SelectItem key={van.id} value={van.id}>
                  {van.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t('vans.settlements.snapshotHint')}</p>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={!vanId || create.isPending}>
            {t('vans.settlements.start')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── one settlement ────────────────────────────────────────────────────────

export function VanSettlementPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const { data: settlement, isLoading, isError } = useVanSettlement(id);
  if (isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (isError || !settlement) return <EmptyState icon={<FileQuestion />} title={t('vans.settlements.notFound')} />;
  // Re-mounted on every save / refresh, so the inputs start from what the server holds.
  return <SettlementEditor key={`${settlement.id}:${settlement.countAt}:${settlement.status}:${settlement.lines.length}`} settlement={settlement} />;
}

interface Draft {
  counted: Record<string, string>;
  unload: Record<string, string>;
  cash: string;
  handOver: string;
  cheques: Record<string, boolean>;
}

function initialDraft(s: VanSettlementDto): Draft {
  return {
    counted: Object.fromEntries(s.lines.map((l) => [l.id, l.counted === null ? '' : String(l.counted)])),
    unload: Object.fromEntries(s.lines.map((l) => [l.id, String(l.unload)])),
    cash: s.cashCountedMinorUnits === null ? '' : minorUnitsToDecimalString(s.cashCountedMinorUnits),
    handOver: s.cashCountedMinorUnits === null ? '' : minorUnitsToDecimalString(s.handOverMinorUnits),
    cheques: Object.fromEntries(s.cheques.map((c) => [c.paymentReceivedId, c.handedOver])),
  };
}

function SettlementEditor({ settlement: s }: { settlement: VanSettlementDto }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const variants = useVariantLookupMap();
  const { data: myVan } = useMyVan();
  const { data: review } = useVanSettlementReview(s.id);
  const act = useVanSettlementAction(s.id);
  const remove = useDeleteVanSettlement();
  const canManage = useHasPermission(INV.vanSettlementsManage);
  const canApprove = useHasPermission(INV.vanSettlementsApprove);
  const isOwnVan = myVan?.warehouseId === s.vanWarehouseId;
  const draft = s.status === 'draft';
  const editable = draft && (canManage || isOwnVan);
  const [d, setD] = useState<Draft>(() => initialDraft(s));
  const [dirty, setDirty] = useState(false);
  const [approving, setApproving] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [adding, setAdding] = useState(false);
  const money = (minor: string) => formatMoney(minor, s.currency);
  const update = (patch: Partial<Draft>) => {
    setD((current) => ({ ...current, ...patch }));
    setDirty(true);
  };

  const countedOf = (line: VanSettlementLineDto) => (editable ? parseQuantity(d.counted[line.id] ?? '') : line.counted);
  const cashCounted = editable ? parseMinor(d.cash) : s.cashCountedMinorUnits;
  const cashDifference = cashCounted && cashCounted !== 'invalid' ? BigInt(cashCounted) - BigInt(s.cashExpectedMinorUnits) : null;

  function buildCount(): UpdateVanSettlementCountDto | null {
    const lines: NonNullable<UpdateVanSettlementCountDto['lines']> = [];
    for (const line of s.lines) {
      const counted = parseQuantity(d.counted[line.id] ?? '');
      const unload = parseQuantity(d.unload[line.id] ?? '0') ?? 0;
      if (Number.isNaN(counted) || Number.isNaN(unload)) {
        toast.error(t('inventory.documents.invalidQuantity'));
        return null;
      }
      lines.push({ id: line.id, counted, unload });
    }
    const body: UpdateVanSettlementCountDto = {
      lines,
      chequesHandedOver: Object.entries(d.cheques).map(([paymentReceivedId, handedOver]) => ({ paymentReceivedId, handedOver })),
    };
    if (s.cashTreasuryId) {
      const cash = parseMinor(d.cash);
      const handOver = parseMinor(d.handOver);
      if (cash === 'invalid' || handOver === 'invalid') {
        toast.error(t('vans.settlements.invalidAmount'));
        return null;
      }
      body.cashCountedMinorUnits = cash;
      if (handOver !== null) body.handOverMinorUnits = handOver;
    }
    return body;
  }

  async function save(quiet = false): Promise<boolean> {
    const body = buildCount();
    if (!body) return false;
    try {
      await act.mutateAsync({ action: 'count', input: body });
      setDirty(false);
      if (!quiet) toast.success(t('vans.settlements.saved'));
      return true;
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
      return false;
    }
  }

  async function refresh() {
    if (dirty && !(await save(true))) return;
    try {
      await act.mutateAsync({ action: 'refresh' });
      toast.success(t('vans.settlements.refreshed'));
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  async function onDelete() {
    if (!(await confirmDialog(t('vans.settlements.deleteConfirm'), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(s.id);
      navigate(VAN_SETTLEMENTS_PATH, { replace: true });
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  async function confirmVoid(input: { reason: string; date: string }): Promise<boolean> {
    try {
      await act.mutateAsync({ action: 'void', input });
      toast.success(t('vans.settlements.voided'));
      return true;
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
      return false;
    }
  }

  const shortageLines = s.lines.filter((line) => {
    const counted = countedOf(line);
    return counted !== null && !Number.isNaN(counted) && round4(counted - line.expected) < 0;
  });

  return (
    <>
      <DocumentHeaderBar
        backTo={VAN_SETTLEMENTS_PATH}
        backLabel={t('documents.back')}
        eyebrow={t('vans.settlements.title')}
        title={`${s.number} — ${s.vanName}`}
        status={<Badge variant={STATUS_VARIANT[s.status]}>{t(`vans.settlements.statuses.${s.status}`)}</Badge>}
        actions={
          <>
            {editable ? (
              <>
                <Button variant="ghost" className="text-destructive" aria-label={t('common.delete')} onClick={onDelete}>
                  <Trash2 className="h-4 w-4" />
                </Button>
                <Button variant="outline" disabled={act.isPending} onClick={refresh}>
                  <RefreshCw className="me-1 h-4 w-4" />
                  {t('vans.settlements.refresh')}
                </Button>
                <Button variant="outline" disabled={act.isPending || !dirty} onClick={() => save()}>
                  {t('vans.settlements.saveCount')}
                </Button>
              </>
            ) : null}
            {draft && canApprove && !isOwnVan ? (
              <Button
                disabled={act.isPending}
                onClick={async () => {
                  if (dirty && !(await save(true))) return;
                  setApproving(true);
                }}
              >
                {t('vans.settlements.approve')}
              </Button>
            ) : null}
            {s.status === 'approved' && canApprove ? (
              <Button variant="outline" className="text-destructive" onClick={() => setVoiding(true)}>
                <Undo2 className="me-1 h-4 w-4" />
                {t('vans.settlements.void')}
              </Button>
            ) : null}
          </>
        }
      />
      <DocumentBody
        main={
          <>
            {s.status === 'voided' ? (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2.5 text-sm font-medium text-danger">
                {t('vans.settlements.voidNotice', { date: formatDate(s.voidDate ?? ''), reason: s.voidReason ?? '' })}
              </p>
            ) : null}
            {draft ? (
              <p className="rounded-lg bg-info-soft px-3 py-2.5 text-sm text-info">
                {t('vans.settlements.draftNotice', { time: new Date(s.countAt).toLocaleString('ar-EG') })}
                {s.unloadDaily ? ` ${t('vans.settlements.unloadDailyNotice')}` : ''}
              </p>
            ) : null}

            <SectionCard
              title={t('vans.settlements.stock.title')}
              flush
              actions={
                editable ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      if (dirty && !(await save(true))) return;
                      setAdding(true);
                    }}
                  >
                    <Plus className="h-4 w-4" />
                    {t('vans.settlements.stock.add')}
                  </Button>
                ) : null
              }
            >
              {s.lines.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">{t('vans.settlements.stock.empty')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('inventory.documents.item')}</TableHead>
                        {(['opening', 'loaded', 'returned', 'sold', 'transferredOut', 'adjusted', 'expected'] as const).map((key) => (
                          <TableHead key={key} className="text-end">
                            {t(`vans.settlements.stock.${key}`)}
                          </TableHead>
                        ))}
                        <TableHead className="min-w-24 text-end">{t('vans.settlements.stock.counted')}</TableHead>
                        <TableHead className="text-end">{t('vans.settlements.stock.difference')}</TableHead>
                        <TableHead className="min-w-24 text-end">{t('vans.settlements.stock.unload')}</TableHead>
                        {!draft ? <TableHead className="text-end">{t('vans.settlements.stock.value')}</TableHead> : null}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {s.lines.map((line) => {
                        const variant = variants.get(line.productVariantId);
                        const counted = countedOf(line);
                        const diff = counted === null || Number.isNaN(counted) ? null : round4(counted - line.expected);
                        const forcedUnload = s.unloadDaily || line.isDamagedLocation;
                        return (
                          <TableRow key={line.id}>
                            <TableCell>
                              <div className="flex min-w-44 flex-col">
                                <span className="font-medium">{variant ? variantDisplayName(variant) : '—'}</span>
                                <span className="text-xs text-muted-foreground">
                                  {line.isDamagedLocation ? t('vans.settlements.stock.damaged') : t('vans.settlements.stock.main')}
                                  {line.lotNumber ? ` · ${t('vans.settlements.stock.lot')} ${line.lotNumber}` : ''}
                                  {line.expiryDate ? ` · ${formatDate(line.expiryDate)}` : ''}
                                  {line.addedByHand ? ` · ${t('vans.settlements.stock.addedByHand')}` : ''}
                                </span>
                              </div>
                            </TableCell>
                            {[line.opening, line.loaded, line.returned, line.sold, line.transferredOut, line.adjusted, line.expected].map((value, index) => (
                              <TableCell key={index} className={`text-end tabular-nums ${index === 6 ? 'font-semibold' : 'text-muted-foreground'}`}>
                                {value === 0 && index !== 6 ? '—' : value}
                              </TableCell>
                            ))}
                            <TableCell className="text-end">
                              {editable ? (
                                <Input
                                  inputMode="decimal"
                                  className="h-8 w-24 text-end tabular-nums"
                                  aria-label={t('vans.settlements.stock.counted')}
                                  value={d.counted[line.id] ?? ''}
                                  onChange={(e) => update({ counted: { ...d.counted, [line.id]: e.target.value } })}
                                />
                              ) : (
                                <span className="tabular-nums">{line.counted ?? '—'}</span>
                              )}
                            </TableCell>
                            <TableCell className={`text-end tabular-nums font-medium ${diff === null || diff === 0 ? 'text-muted-foreground' : diff < 0 ? 'text-danger' : 'text-success'}`}>
                              {diff === null ? '—' : diff > 0 ? `+${diff}` : diff}
                            </TableCell>
                            <TableCell className="text-end">
                              {editable && !forcedUnload ? (
                                <Input
                                  inputMode="decimal"
                                  className="h-8 w-24 text-end tabular-nums"
                                  aria-label={t('vans.settlements.stock.unload')}
                                  value={d.unload[line.id] ?? '0'}
                                  onChange={(e) => update({ unload: { ...d.unload, [line.id]: e.target.value } })}
                                />
                              ) : (
                                <span className="tabular-nums" title={forcedUnload && draft ? t('vans.settlements.stock.unloadAll') : undefined}>
                                  {draft && forcedUnload ? (counted === null || Number.isNaN(counted) ? '—' : counted) : line.unload}
                                </span>
                              )}
                            </TableCell>
                            {!draft ? (
                              <TableCell className="text-end tabular-nums">
                                {line.differenceCostMinorUnits === null ? '—' : minorUnitsToDecimalString(line.differenceCostMinorUnits)}
                              </TableCell>
                            ) : null}
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
              {editable && s.lines.length ? (
                <div className="border-t p-3">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => update({ counted: Object.fromEntries(s.lines.map((l) => [l.id, d.counted[l.id] || String(l.expected)])) })}
                  >
                    {t('vans.settlements.stock.fillExpected')}
                  </Button>
                </div>
              ) : null}
            </SectionCard>

            {s.cheques.length ? (
              <SectionCard title={t('vans.settlements.cheques.title')}>
                <ul className="grid gap-2 text-sm">
                  {s.cheques.map((c) => (
                    <li key={c.paymentReceivedId} className="flex flex-wrap items-center gap-3 tabular-nums">
                      <Checkbox
                        checked={editable ? Boolean(d.cheques[c.paymentReceivedId]) : c.handedOver}
                        disabled={!editable}
                        aria-label={t('vans.settlements.cheques.handedOver')}
                        onCheckedChange={(checked) => update({ cheques: { ...d.cheques, [c.paymentReceivedId]: checked === true } })}
                      />
                      <span>
                        {c.chequeNumber ?? c.paymentNumber} — {c.customerName} — {money(c.amountMinorUnits)}
                        {c.dueDate ? ` — ${formatDate(c.dueDate)}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">{t('vans.settlements.cheques.hint')}</p>
              </SectionCard>
            ) : null}

            {review && (review.creditByCustomer.length || review.returns.length) ? (
              <SectionCard title={t('vans.settlements.review.title')}>
                {review.creditByCustomer.length ? (
                  <>
                    <p className="mb-2 text-sm font-medium">{t('vans.settlements.review.credit')}</p>
                    <ul className="mb-4 grid gap-1 text-sm">
                      {review.creditByCustomer.map((c) => (
                        <li key={c.customerId} className="flex justify-between gap-3 tabular-nums">
                          <span>
                            {c.customerName} ({t('vans.settlements.review.invoices', { count: c.invoiceCount })})
                          </span>
                          <span>{money(c.unpaidMinorUnits)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {review.returns.length ? (
                  <>
                    <p className="mb-2 text-sm font-medium">{t('vans.settlements.review.returns')}</p>
                    <ul className="grid gap-1 text-sm">
                      {review.returns.map((r) => (
                        <li key={r.id} className="tabular-nums">
                          {r.number} — {r.customerName} {r.date ? `— ${formatDate(r.date)}` : ''}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </SectionCard>
            ) : null}
          </>
        }
        side={
          <>
            <SectionCard title={t('vans.settlements.summary')}>
              <dl className="grid gap-2 text-sm">
                <Row label={t('vans.settlements.rep')} value={s.salesRepName} />
                <Row label={t('vans.settlements.employee')} value={s.employeeName ?? t('vans.settlements.agent')} />
                <Row label={t('vans.settlements.period')} value={s.periodFrom ? new Date(s.periodFrom).toLocaleString('ar-EG') : t('vans.settlements.firstSettlement')} />
                <Row label={t('vans.settlements.countAt')} value={new Date(s.countAt).toLocaleString('ar-EG')} />
                {s.approvedByName ? <Row label={t('vans.settlements.approvedBy')} value={s.approvedByName} /> : null}
                {s.unloadTransferNumber ? <Row label={t('vans.settlements.unloadTransfer')} value={s.unloadTransferNumber} /> : null}
                {s.unloadDamagedTransferNumber ? <Row label={t('vans.settlements.unloadDamagedTransfer')} value={s.unloadDamagedTransferNumber} /> : null}
                {s.loanNumber ? <Row label={t('vans.settlements.loan')} value={`${s.loanNumber} — ${money(s.loanMinorUnits)}`} /> : null}
                {s.status !== 'draft' && s.stockTreatment ? (
                  <Row label={t('vans.settlements.stockShortage')} value={`${money(s.stockShortageChargeMinorUnits)} — ${t(`vans.settlements.treatments.${s.stockTreatment}`)}`} />
                ) : null}
              </dl>
            </SectionCard>
            <SectionCard title={t('vans.settlements.cash.title')}>
              {!s.cashTreasuryId ? (
                <p className="text-sm text-muted-foreground">{t('vans.settlements.cash.noBox')}</p>
              ) : (
                <div className="grid gap-3 text-sm">
                  <p className="text-xs text-muted-foreground">{s.cashTreasuryName}</p>
                  <dl className="grid gap-1.5">
                    <Row label={t('vans.settlements.cash.opening')} value={money(s.cashOpeningMinorUnits)} />
                    <Row label={t('vans.settlements.cash.collections')} value={money(s.cashCollectionsMinorUnits)} />
                    <Row label={t('vans.settlements.cash.expenses')} value={`− ${money(s.cashExpensesMinorUnits)}`} />
                    <Row label={t('vans.settlements.cash.handedOver')} value={`− ${money(s.cashHandedOverMinorUnits)}`} />
                    {s.cashOtherMinorUnits !== '0' ? <Row label={t('vans.settlements.cash.other')} value={money(s.cashOtherMinorUnits)} /> : null}
                    <Row label={t('vans.settlements.cash.expected')} value={money(s.cashExpectedMinorUnits)} strong />
                  </dl>
                  {editable ? (
                    <>
                      <div className="grid gap-1.5">
                        <Label>{t('vans.settlements.cash.counted')}</Label>
                        <Input inputMode="decimal" className="tabular-nums" value={d.cash} onChange={(e) => update({ cash: e.target.value, handOver: e.target.value })} />
                      </div>
                      <div className="grid gap-1.5">
                        <Label>{t('vans.settlements.cash.handOver')}</Label>
                        <Input inputMode="decimal" className="tabular-nums" value={d.handOver} onChange={(e) => update({ handOver: e.target.value })} />
                      </div>
                    </>
                  ) : (
                    <dl className="grid gap-1.5">
                      <Row label={t('vans.settlements.cash.counted')} value={s.cashCountedMinorUnits === null ? '—' : money(s.cashCountedMinorUnits)} />
                      <Row label={t('vans.settlements.cash.handOver')} value={`${money(s.handOverMinorUnits)}${s.handOverTreasuryName ? ` → ${s.handOverTreasuryName}` : ''}`} />
                      {s.cashTreatment ? <Row label={t('vans.settlements.cash.shortageTreatment')} value={t(`vans.settlements.treatments.${s.cashTreatment}`)} /> : null}
                    </dl>
                  )}
                  {cashDifference !== null ? (
                    <p className={`font-medium tabular-nums ${cashDifference === 0n ? 'text-muted-foreground' : cashDifference < 0n ? 'text-danger' : 'text-success'}`}>
                      {cashDifference === 0n
                        ? t('vans.settlements.cash.balanced')
                        : cashDifference < 0n
                          ? t('vans.settlements.cash.shortage', { amount: money((-cashDifference).toString()) })
                          : t('vans.settlements.cash.surplus', { amount: money(cashDifference.toString()) })}
                    </p>
                  ) : null}
                </div>
              )}
            </SectionCard>
          </>
        }
      />
      {approving ? <ApproveDialog settlement={s} hasStockShortage={shortageLines.length > 0} cashDifference={cashDifference} onClose={() => setApproving(false)} /> : null}
      {adding ? <AddLineDialog settlementId={s.id} onClose={() => setAdding(false)} /> : null}
      <VoidPaymentDialog
        open={voiding}
        onOpenChange={setVoiding}
        number={s.number}
        paymentDate={s.settlementDate}
        title={t('vans.settlements.voidTitle', { number: s.number })}
        description={t('vans.settlements.voidDescription')}
        confirmLabel={t('vans.settlements.void')}
        busy={act.isPending}
        onConfirm={confirmVoid}
      />
    </>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`text-end tabular-nums ${strong ? 'font-semibold' : ''}`}>{value}</dd>
    </div>
  );
}

function ApproveDialog({
  settlement: s,
  hasStockShortage,
  cashDifference,
  onClose,
}: {
  settlement: VanSettlementDto;
  hasStockShortage: boolean;
  cashDifference: bigint | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const act = useVanSettlementAction(s.id);
  const defaultTreatment: VanShortageTreatmentDto = s.employeeId ? 'rep' : 'expense';
  const [box, setBox] = useState<string | null>(s.suggestedHandOverTreasuryId);
  const [cashTreatment, setCashTreatment] = useState<VanShortageTreatmentDto>(defaultTreatment);
  const [stockTreatment, setStockTreatment] = useState<VanShortageTreatmentDto>(defaultTreatment);
  const [installments, setInstallments] = useState('1');
  const cashShort = cashDifference !== null && cashDifference < 0n;
  const anyRep = (cashShort && cashTreatment === 'rep') || (hasStockShortage && stockTreatment === 'rep');
  const treatments: VanShortageTreatmentDto[] = s.employeeId ? ['rep', 'expense', 'paid'] : ['expense', 'paid'];
  useEffect(() => setBox((current) => current ?? s.suggestedHandOverTreasuryId), [s.suggestedHandOverTreasuryId]);

  async function submit() {
    const count = Number(installments);
    if (anyRep && (!Number.isInteger(count) || count < 1 || count > 120)) {
      toast.error(t('vans.settlements.approveDialog.badInstallments'));
      return;
    }
    try {
      await act.mutateAsync({
        action: 'approve',
        input: {
          handOverTreasuryId: box,
          ...(cashShort ? { cashTreatment } : {}),
          ...(hasStockShortage ? { stockTreatment } : {}),
          ...(anyRep ? { loanInstallments: count } : {}),
        },
      });
      toast.success(t('vans.settlements.approved'));
      onClose();
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  const treatmentSelect = (value: VanShortageTreatmentDto, onChange: (v: VanShortageTreatmentDto) => void, label: string) => (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      <Select value={value} onValueChange={(v) => onChange(v as VanShortageTreatmentDto)}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {treatments.map((key) => (
            <SelectItem key={key} value={key}>
              {t(`vans.settlements.treatments.${key}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('vans.settlements.approveDialog.title', { number: s.number })}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          {s.cashTreasuryId || (cashShort && cashTreatment === 'paid') || (hasStockShortage && stockTreatment === 'paid') ? (
            <TreasurySelect value={box} onChange={setBox} currency={s.currency} direction="deposit" branchId={s.branchId} label={t('vans.settlements.approveDialog.box')} />
          ) : null}
          {cashShort ? treatmentSelect(cashTreatment, setCashTreatment, t('vans.settlements.approveDialog.cashShortage', { amount: formatMoney((-cashDifference!).toString(), s.currency) })) : null}
          {hasStockShortage ? treatmentSelect(stockTreatment, setStockTreatment, t('vans.settlements.approveDialog.stockShortage')) : null}
          {!s.employeeId && (cashShort || hasStockShortage) ? <p className="text-xs text-muted-foreground">{t('vans.settlements.approveDialog.agentHint')}</p> : null}
          {anyRep ? (
            <div className="grid gap-1.5">
              <Label>{t('vans.settlements.approveDialog.installments')}</Label>
              <Input inputMode="numeric" value={installments} onChange={(e) => setInstallments(e.target.value)} />
              <p className="text-xs text-muted-foreground">{t('vans.settlements.approveDialog.loanHint')}</p>
            </div>
          ) : null}
          <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">{t('vans.settlements.approveDialog.effects')}</p>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={act.isPending}>
            {t('vans.settlements.approve')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** An item found on the van that the snapshot did not list (or in the damaged location). */
function AddLineDialog({ settlementId, onClose }: { settlementId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const act = useVanSettlementAction(settlementId);
  const [variantId, setVariantId] = useState<string | undefined>();
  const [lot, setLot] = useState('');
  const [counted, setCounted] = useState('');
  const [damaged, setDamaged] = useState(false);
  const quantity = useMemo(() => parseQuantity(counted), [counted]);

  async function submit() {
    if (!variantId || quantity === null || Number.isNaN(quantity)) {
      toast.error(t('inventory.documents.invalidQuantity'));
      return;
    }
    try {
      await act.mutateAsync({ action: 'count', input: { addLines: [{ productVariantId: variantId, counted: quantity, damaged, lotNumber: lot.trim() || null }] } });
      onClose();
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('vans.settlements.stock.add')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          <ProductVariantPicker value={variantId} onChange={(id) => setVariantId(id)} activeOnly />
          <div className="grid gap-1.5">
            <Label>{t('vans.settlements.stock.lot')}</Label>
            <Input value={lot} onChange={(e) => setLot(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>{t('vans.settlements.stock.counted')}</Label>
            <Input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={damaged} onCheckedChange={(c) => setDamaged(c === true)} />
            {t('vans.settlements.stock.damaged')}
          </label>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={act.isPending}>
            {t('vans.settlements.stock.addConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
