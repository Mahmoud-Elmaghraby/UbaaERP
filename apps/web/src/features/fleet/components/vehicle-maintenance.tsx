import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Plus, Trash2 } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { FleetPaymentMethodDto, VehicleServicePlanDto, VehicleServiceRecordDto, VehicleServiceTypeDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Card,
  CardContent,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  toast,
  useHasPermission,
} from '@erp-platform/ui';

import { FLEET, PURCH } from '../../../lib/permissions';
import { decimalToMinorUnits, minorUnitsToDecimalString, sumMinorUnits } from '../../../lib/money';
import { Amount, AMOUNT_CELL } from '../../../components/amount';
import { ServerDocumentList } from '../../../components/list/server-document-list';
import { SelectFilter } from '../../../components/list/select-filter';
import { confirmDialog } from '../../../components/feedback/confirm-dialog';
import { SupplierPicker } from '../../purchases/lib/supplier-picker';
import { TreasurySelect } from '../../../components/document/treasury-select';
import { useBaseCurrency } from '../../settings/queries';
import {
  useAddServicePlan,
  useCreateServiceRecord,
  useDeleteServicePlan,
  useDeleteServiceType,
  useSaveServiceType,
  useServicePlans,
  useServiceTypes,
  useUpdateServicePlan,
  useVehicles,
  useVoidServiceRecord,
} from '../api/queries';
import { DueStatusBadge, NONE, fleetError, formatKm, todayIso } from './fleet-common';
import { Field } from './vehicle-form-dialog';
import { VoidCostDialog } from './fuel';

// ── plans ────────────────────────────────────────────────────────────────────

/** Maintenance plans of one vehicle (with add / switch off / delete), or of the whole fleet (read-only). */
export function ServicePlansSection({ vehicleId }: { vehicleId?: string }) {
  const { t } = useTranslation();
  const { data: plans = [] } = useServicePlans(vehicleId);
  const update = useUpdateServicePlan();
  const remove = useDeleteServicePlan();
  const [adding, setAdding] = useState(false);
  const canManage = useHasPermission(FLEET.manage);

  async function toggle(plan: VehicleServicePlanDto, isActive: boolean) {
    try {
      await update.mutateAsync({ id: plan.id, input: { isActive } });
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  async function handleDelete(plan: VehicleServicePlanDto) {
    if (!(await confirmDialog(t('fleet.plans.deleteConfirm', { name: plan.serviceTypeName }), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(plan.id);
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <div className="grid gap-3">
      {vehicleId ? (
        <div className="flex justify-end">
          <Can permission={FLEET.manage}>
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus />
              {t('fleet.plans.new')}
            </Button>
          </Can>
        </div>
      ) : null}
      <Table>
        <TableHeader>
          <TableRow>
            {!vehicleId ? <TableHead>{t('fleet.vehicle')}</TableHead> : null}
            <TableHead>{t('fleet.plans.type')}</TableHead>
            <TableHead>{t('fleet.plans.every')}</TableHead>
            <TableHead>{t('fleet.plans.last')}</TableHead>
            <TableHead>{t('fleet.plans.next')}</TableHead>
            <TableHead>{t('fleet.plans.dueLabel')}</TableHead>
            {vehicleId && canManage ? <TableHead>{t('fleet.plans.active')}</TableHead> : null}
            {vehicleId && canManage ? <TableHead /> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {plans.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} className="py-6 text-center text-sm text-muted-foreground">
                {t('fleet.plans.empty')}
              </TableCell>
            </TableRow>
          ) : null}
          {plans.map((p) => (
            <TableRow key={p.id} className={p.isActive ? '' : 'text-muted-foreground'}>
              {!vehicleId ? (
                <TableCell>
                  <Link className="text-primary hover:underline" to={`/fleet/vehicles/${p.vehicleId}`}>
                    {p.vehiclePlate}
                  </Link>
                </TableCell>
              ) : null}
              <TableCell>{p.serviceTypeName}</TableCell>
              <TableCell className="whitespace-nowrap">{intervalText(t, p.intervalKm, p.intervalMonths)}</TableCell>
              <TableCell className="whitespace-nowrap">
                {p.lastDate ?? '—'}
                {p.lastOdometer !== null ? ` · ${formatKm(p.lastOdometer)} ${t('fleet.km')}` : ''}
                {p.lastServiceNumber ? <div className="text-xs text-muted-foreground">{p.lastServiceNumber}</div> : p.lastDate ? <div className="text-xs text-muted-foreground">{t('fleet.plans.baseline')}</div> : null}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {[p.nextDueDate, p.nextDueOdometer !== null ? `${formatKm(p.nextDueOdometer)} ${t('fleet.km')}` : null].filter(Boolean).join(' / ') || '—'}
              </TableCell>
              <TableCell>
                <DueStatusBadge status={p.dueStatus} />
              </TableCell>
              {vehicleId && canManage ? (
                <TableCell>
                  <Switch checked={p.isActive} onCheckedChange={(c) => toggle(p, c)} />
                </TableCell>
              ) : null}
              {vehicleId && canManage ? (
                <TableCell className="text-end">
                  <Button variant="ghost" size="icon" onClick={() => handleDelete(p)} aria-label={t('common.delete')}>
                    <Trash2 />
                  </Button>
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {vehicleId ? <PlanDialog vehicleId={vehicleId} open={adding} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

function intervalText(t: (key: string, o?: Record<string, unknown>) => string, km: number | null, months: number | null): string {
  return [km ? t('fleet.plans.everyKm', { km: formatKm(km) }) : null, months ? t('fleet.plans.everyMonths', { count: months }) : null].filter(Boolean).join(' / ');
}

function PlanDialog({ vehicleId, open, onClose }: { vehicleId: string; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const add = useAddServicePlan(vehicleId);
  const { data: types = [] } = useServiceTypes();
  const [typeId, setTypeId] = useState('');
  const [km, setKm] = useState('');
  const [months, setMonths] = useState('');
  const [remindKm, setRemindKm] = useState('500');
  const [remindDays, setRemindDays] = useState('14');
  const [baselineDate, setBaselineDate] = useState('');
  const [baselineOdometer, setBaselineOdometer] = useState('');

  useEffect(() => {
    if (!open) return;
    setTypeId('');
    setKm('');
    setMonths('');
    setRemindKm('500');
    setRemindDays('14');
    setBaselineDate('');
    setBaselineOdometer('');
  }, [open]);

  function pickType(id: string) {
    setTypeId(id);
    const type = types.find((ty) => ty.id === id);
    setKm(type?.intervalKm ? String(type.intervalKm) : '');
    setMonths(type?.intervalMonths ? String(type.intervalMonths) : '');
  }

  async function submit() {
    if (!typeId) return;
    try {
      await add.mutateAsync({
        serviceTypeId: typeId,
        intervalKm: km ? Number(km) : null,
        intervalMonths: months ? Number(months) : null,
        remindKm: Number(remindKm || '0'),
        remindDays: Number(remindDays || '0'),
        baselineDate: baselineDate || null,
        baselineOdometer: baselineOdometer ? Number(baselineOdometer) : null,
      });
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('fleet.plans.new')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label={t('fleet.plans.type')} required>
              <Select value={typeId} onValueChange={pickType}>
                <SelectTrigger>
                  <SelectValue placeholder={t('fleet.plans.pickType')} />
                </SelectTrigger>
                <SelectContent>
                  {types
                    .filter((ty) => ty.isActive)
                    .map((ty) => (
                      <SelectItem key={ty.id} value={ty.id}>
                        {ty.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field label={t('fleet.plans.intervalKm')}>
            <Input type="number" value={km} onChange={(e) => setKm(e.target.value)} />
          </Field>
          <Field label={t('fleet.plans.intervalMonths')}>
            <Input type="number" value={months} onChange={(e) => setMonths(e.target.value)} />
          </Field>
          <Field label={t('fleet.plans.remindKm')}>
            <Input type="number" value={remindKm} onChange={(e) => setRemindKm(e.target.value)} />
          </Field>
          <Field label={t('fleet.plans.remindDays')}>
            <Input type="number" value={remindDays} onChange={(e) => setRemindDays(e.target.value)} />
          </Field>
          <Field label={t('fleet.plans.baselineDate')} hint={t('fleet.plans.baselineHint')}>
            <Input type="date" value={baselineDate} onChange={(e) => setBaselineDate(e.target.value)} />
          </Field>
          <Field label={t('fleet.plans.baselineOdometer')}>
            <Input type="number" value={baselineOdometer} onChange={(e) => setBaselineOdometer(e.target.value)} />
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={!typeId || add.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── maintenance log ──────────────────────────────────────────────────────────

type RecordTab = 'all' | 'done' | 'voided';
const RECORD_TABS: readonly RecordTab[] = ['all', 'done', 'voided'];
const RECORD_FILTER_KEYS = ['vehicle'] as const;

/**
 * The maintenance log (MS-) of one vehicle, or of the whole fleet — server-paged (gap #59): tabs done / voided with
 * counts, vehicle (fleet-wide) and supplier filters, service date and branch, search by number / plate / workshop,
 * totals of the cost (a voided record counts 0), Excel export.
 */
export function ServiceRecordsSection({ vehicleId }: { vehicleId?: string }) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [voiding, setVoiding] = useState<VehicleServiceRecordDto | null>(null);
  const fleetWide = !vehicleId;
  const baseQuery = useMemo(() => (vehicleId ? { vehicleId } : undefined), [vehicleId]);
  const { data: vehicles = [] } = useVehicles({ includeRetired: true });
  const vehicleOptions = useMemo(() => vehicles.map((v) => ({ id: v.id, name: `${v.plateNumber} · ${v.code}` })), [vehicles]);

  const columns = useMemo<ColumnDef<VehicleServiceRecordDto>[]>(
    () => [
      { id: 'number', header: t('fleet.services.number'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.number}</span> },
      { id: 'date', header: t('fleet.services.date'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.serviceDate}</span> },
      ...(fleetWide
        ? [
            {
              id: 'vehicle',
              header: t('fleet.vehicle'),
              cell: ({ row }) => (
                <Link className="text-primary hover:underline" to={`/fleet/vehicles/${row.original.vehicleId}`} onClick={(e) => e.stopPropagation()}>
                  {row.original.vehiclePlate}
                </Link>
              ),
            } satisfies ColumnDef<VehicleServiceRecordDto>,
          ]
        : []),
      { id: 'items', header: t('fleet.services.items'), cell: ({ row }) => row.original.items.map((i) => i.serviceTypeName ?? i.description).join('، ') },
      { id: 'odometer', header: t('fleet.fields.odometer'), cell: ({ row }) => <span className="tabular-nums">{formatKm(row.original.odometer)}</span> },
      { id: 'vendor', header: t('fleet.services.vendor'), cell: ({ row }) => row.original.supplierName ?? row.original.vendorName ?? '—' },
      {
        id: 'total',
        header: () => <div className={AMOUNT_CELL}>{t('fleet.services.total')}</div>,
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className={`${AMOUNT_CELL} ${r.status === 'voided' ? 'text-muted-foreground line-through' : ''}`}>
              <Amount value={r.total.amountMinorUnits} currency={r.total.currency} />
              {r.paymentMethod !== 'none' ? (
                <div className="text-xs text-muted-foreground">{r.paymentMethod === 'treasury' ? r.treasuryName : t('fleet.payment.onSupplier')}</div>
              ) : null}
            </div>
          );
        },
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => (
          <div className="text-end">
            {row.original.status === 'voided' ? (
              <Badge variant="neutral">{t('fleet.services.voided')}</Badge>
            ) : (
              <Can permission={FLEET.servicesManage}>
                <Button variant="ghost" size="sm" onClick={() => setVoiding(row.original)}>
                  {t('fleet.services.void')}
                </Button>
              </Can>
            )}
          </div>
        ),
      },
    ],
    [t, fleetWide],
  );

  return (
    <div className="grid gap-3">
      <Can permission={FLEET.servicesManage}>
        <div>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus />
            {t('fleet.services.new')}
          </Button>
        </div>
      </Can>
      <ServerDocumentList<VehicleServiceRecordDto, RecordTab>
        embedded
        title={t('fleet.services.log')}
        path="/vehicle-services"
        queryKey={['fleet', 'services']}
        tabs={RECORD_TABS}
        tabLabel={(tab) => t(`fleet.services.tabs.${tab}`)}
        baseQuery={baseQuery}
        partyKey={fleetWide ? 'supplierId' : undefined}
        extraFilterKeys={fleetWide ? RECORD_FILTER_KEYS : undefined}
        extraQuery={fleetWide ? (params) => ({ vehicleId: params.get('vehicle') ?? undefined }) : undefined}
        toolbarExtra={
          fleetWide
            ? ({ params, update }) => (
                <SelectFilter
                  value={params.get('vehicle')}
                  onChange={(vehicle) => update({ vehicle })}
                  options={vehicleOptions}
                  allLabel={t('fleet.allVehicles')}
                  label={t('fleet.vehicle')}
                  className="w-52"
                />
              )
            : undefined
        }
        branches={fleetWide}
        branchColumn={false}
        columns={columns}
        searchPlaceholder={t('fleet.services.search')}
        totals={{ count: (count) => t('fleet.services.count', { count }) }}
        exportSpec={{
          fileName: 'maintenance-log',
          header: [
            t('fleet.services.number'),
            t('fleet.services.date'),
            t('fleet.vehicle'),
            t('fleet.services.items'),
            t('fleet.fields.odometer'),
            t('fleet.services.vendor'),
            t('fleet.services.total'),
            t('common.status'),
          ],
          row: (r) => [
            r.number,
            r.serviceDate,
            r.vehiclePlate,
            r.items.map((i) => i.serviceTypeName ?? i.description).join('، '),
            r.odometer,
            r.supplierName ?? r.vendorName ?? '',
            Number(minorUnitsToDecimalString(r.total.amountMinorUnits)),
            r.status === 'voided' ? t('fleet.services.voided') : '',
          ],
        }}
      />
      <ServiceRecordDialog vehicleId={vehicleId} open={creating} onClose={() => setCreating(false)} />
      <VoidRecordDialog record={voiding} onClose={() => setVoiding(null)} />
    </div>
  );
}

interface ItemForm {
  key: number;
  serviceTypeId: string;
  description: string;
  amount: string;
}

function ServiceRecordDialog({ vehicleId, open, onClose }: { vehicleId?: string; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const create = useCreateServiceRecord();
  const { data: types = [] } = useServiceTypes();
  const { data: vehicles = [] } = useVehicles({});
  const canPickSupplier = useHasPermission(PURCH.view);
  const [vehicle, setVehicle] = useState('');
  const [date, setDate] = useState(todayIso());
  const [odometer, setOdometer] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<ItemForm[]>([]);
  const currency = useBaseCurrency();
  const [paymentMethod, setPaymentMethod] = useState<FleetPaymentMethodDto>('none');
  const [treasuryId, setTreasuryId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setVehicle(vehicleId ?? '');
    setDate(todayIso());
    setOdometer('');
    setVendorName('');
    setSupplierId(null);
    setNotes('');
    setPaymentMethod('none');
    setItems([{ key: Date.now(), serviceTypeId: NONE, description: '', amount: '' }]);
  }, [open, vehicleId]);

  const setItem = (key: number, patch: Partial<ItemForm>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const amounts = items.map((i) => (i.amount.trim() ? safeMinor(i.amount) : '0'));
  const total = sumMinorUnits(amounts);

  async function submit() {
    if (!vehicle) {
      toast.error(t('fleet.services.pickVehicle'));
      return;
    }
    const lines = items.filter((i) => i.serviceTypeId !== NONE || i.description.trim());
    if (lines.length === 0) {
      toast.error(t('fleet.services.itemsRequired'));
      return;
    }
    if (paymentMethod === 'supplier' && !supplierId) {
      toast.error(t('fleet.payment.pickSupplier'));
      return;
    }
    try {
      await create.mutateAsync({
        vehicleId: vehicle,
        serviceDate: date,
        odometer: odometer ? Number(odometer) : null,
        vendorName: vendorName.trim() || null,
        supplierId,
        notes: notes.trim() || null,
        paymentMethod,
        treasuryId: paymentMethod === 'treasury' ? treasuryId : null,
        items: lines.map((i) => ({
          serviceTypeId: i.serviceTypeId !== NONE ? i.serviceTypeId : null,
          description: i.description.trim() || null,
          amountMinorUnits: i.amount.trim() ? decimalToMinorUnits(i.amount.trim()) : '0',
        })),
      });
      toast.success(t('fleet.form.saved'));
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('fleet.services.new')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-3">
          {!vehicleId ? (
            <Field label={t('fleet.vehicle')} required>
              <Select value={vehicle} onValueChange={setVehicle}>
                <SelectTrigger>
                  <SelectValue placeholder={t('fleet.services.pickVehicle')} />
                </SelectTrigger>
                <SelectContent>
                  {vehicles.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      {v.plateNumber}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <Field label={t('fleet.services.date')} required>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.odometer')}>
            <Input type="number" value={odometer} onChange={(e) => setOdometer(e.target.value)} />
          </Field>
          <Field label={t('fleet.services.vendor')}>
            <Input value={vendorName} onChange={(e) => setVendorName(e.target.value)} placeholder={t('fleet.services.vendorPlaceholder')} />
          </Field>
          {canPickSupplier ? (
            <Field label={t('fleet.services.supplier')} hint={t('fleet.services.supplierHint')}>
              <SupplierPicker value={supplierId} onChange={(id) => setSupplierId(id)} />
            </Field>
          ) : null}
        </div>
        <div className="grid gap-2">
          <Label>{t('fleet.services.items')}</Label>
          {items.map((item) => (
            <div key={item.key} className="grid grid-cols-[1fr_1fr_8rem_auto] items-center gap-2">
              <Select value={item.serviceTypeId} onValueChange={(v) => setItem(item.key, { serviceTypeId: v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t('fleet.services.otherWork')}</SelectItem>
                  {types
                    .filter((ty) => ty.isActive)
                    .map((ty) => (
                      <SelectItem key={ty.id} value={ty.id}>
                        {ty.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <Input value={item.description} onChange={(e) => setItem(item.key, { description: e.target.value })} placeholder={t('fleet.services.description')} />
              <Input inputMode="decimal" value={item.amount} onChange={(e) => setItem(item.key, { amount: e.target.value })} placeholder={t('fleet.services.amount')} />
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setItems((list) => (list.length > 1 ? list.filter((i) => i.key !== item.key) : list))}
                aria-label={t('common.delete')}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          <div className="flex items-center justify-between">
            <Button variant="outline" size="sm" onClick={() => setItems((list) => [...list, { key: Date.now(), serviceTypeId: NONE, description: '', amount: '' }])}>
              <Plus />
              {t('fleet.services.addItem')}
            </Button>
            <span className="text-sm">
              {t('fleet.services.total')}: <Amount value={total} />
            </span>
          </div>
        </div>
        <PaymentFields
          method={paymentMethod}
          onMethod={setPaymentMethod}
          treasuryId={treasuryId}
          onTreasury={setTreasuryId}
          currency={currency}
          supplierHint={t('fleet.payment.serviceSupplierHint')}
          showSupplier={false}
        />
        <Field label={t('fleet.fields.notes')}>
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={create.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function safeMinor(text: string): string {
  try {
    return decimalToMinorUnits(text.trim());
  } catch {
    return '0';
  }
}

/**
 * How a maintenance record / renewal was paid (migration 0161): not through Ubaa, from a treasury now, or on the
 * supplier's account. The supplier itself is picked by the caller's own field unless `showSupplier`.
 */
export function PaymentFields({
  method,
  onMethod,
  treasuryId,
  onTreasury,
  currency,
  supplierHint,
  showSupplier,
  supplierId,
  onSupplier,
}: {
  method: FleetPaymentMethodDto;
  onMethod: (method: FleetPaymentMethodDto) => void;
  treasuryId: string | null;
  onTreasury: (id: string | null) => void;
  currency: string;
  supplierHint: string;
  showSupplier: boolean;
  supplierId?: string | null;
  onSupplier?: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={t('fleet.payment.method')}>
        <Select value={method} onValueChange={(v) => onMethod(v as FleetPaymentMethodDto)}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t('fleet.payment.methods.none')}</SelectItem>
            <SelectItem value="treasury">{t('fleet.payment.methods.treasury')}</SelectItem>
            <SelectItem value="supplier">{t('fleet.payment.methods.supplier')}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {method === 'treasury' ? <TreasurySelect value={treasuryId} onChange={onTreasury} currency={currency} direction="withdraw" label={t('fleet.payment.treasury')} /> : null}
      {method === 'supplier' && showSupplier && onSupplier ? (
        <Field label={t('fleet.payment.supplier')} required hint={supplierHint}>
          <SupplierPicker value={supplierId} onChange={(id) => onSupplier(id)} />
        </Field>
      ) : null}
      {method === 'supplier' && !showSupplier ? <p className="self-end text-xs text-muted-foreground">{supplierHint}</p> : null}
    </div>
  );
}

function VoidRecordDialog({ record, onClose }: { record: VehicleServiceRecordDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const voidRecord = useVoidServiceRecord();
  return (
    <VoidCostDialog
      open={record !== null}
      title={t('fleet.services.voidTitle', { number: record?.number ?? '' })}
      pending={voidRecord.isPending}
      onSubmit={async (input) => {
        if (record) await voidRecord.mutateAsync({ id: record.id, ...input });
      }}
      onClose={onClose}
    />
  );
}

/** «الصيانة» — the fleet's maintenance log and every plan's next due point. */
export function MaintenancePage() {
  const { t } = useTranslation();
  return (
    <div className="grid gap-6">
      <PageHeader title={t('fleet.services.title')} description={t('fleet.services.subtitle')} />
      <Tabs defaultValue="log">
        <TabsList>
          <TabsTrigger value="log">{t('fleet.services.log')}</TabsTrigger>
          <TabsTrigger value="plans">{t('fleet.plans.title')}</TabsTrigger>
        </TabsList>
        <TabsContent value="log">
          <Card>
            <CardContent className="p-4">
              <ServiceRecordsSection />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="plans">
          <Card>
            <CardContent className="p-4">
              <ServicePlansSection />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── service types (settings) ─────────────────────────────────────────────────

/** «أنواع الصيانة» — oil change, tyres… with the default interval a new plan starts from. */
export function ServiceTypesPage() {
  const { t } = useTranslation();
  const { data: types = [] } = useServiceTypes();
  const remove = useDeleteServiceType();
  const [editing, setEditing] = useState<VehicleServiceTypeDto | 'new' | null>(null);

  async function handleDelete(type: VehicleServiceTypeDto) {
    if (!(await confirmDialog(t('fleet.serviceTypes.deleteConfirm', { name: type.name }), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(type.id);
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('fleet.serviceTypes.title')}
        description={t('fleet.serviceTypes.subtitle')}
        actions={
          <Can permission={FLEET.manage}>
            <Button onClick={() => setEditing('new')}>
              <Plus />
              {t('fleet.serviceTypes.new')}
            </Button>
          </Can>
        }
      />
      <Card>
        <CardContent className="p-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('fleet.serviceTypes.name')}</TableHead>
                <TableHead>{t('fleet.plans.every')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {types.map((type) => (
                <TableRow key={type.id} className={type.isActive ? '' : 'text-muted-foreground'}>
                  <TableCell>
                    {type.name} {type.isActive ? null : <Badge variant="neutral">{t('common.inactive')}</Badge>}
                  </TableCell>
                  <TableCell>{intervalText(t, type.intervalKm, type.intervalMonths) || '—'}</TableCell>
                  <TableCell className="whitespace-nowrap text-end">
                    <Can permission={FLEET.manage}>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(type)}>
                        {t('common.edit')}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => handleDelete(type)}>
                        {t('common.delete')}
                      </Button>
                    </Can>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <ServiceTypeDialog value={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function ServiceTypeDialog({ value, onClose }: { value: VehicleServiceTypeDto | 'new' | null; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSaveServiceType();
  const existing = value && value !== 'new' ? value : null;
  const [name, setName] = useState('');
  const [km, setKm] = useState('');
  const [months, setMonths] = useState('');
  const [isActive, setIsActive] = useState(true);

  useEffect(() => {
    setName(existing?.name ?? '');
    setKm(existing?.intervalKm ? String(existing.intervalKm) : '');
    setMonths(existing?.intervalMonths ? String(existing.intervalMonths) : '');
    setIsActive(existing?.isActive ?? true);
  }, [value]);

  async function submit() {
    if (!name.trim()) return;
    const input = { name: name.trim(), intervalKm: km ? Number(km) : null, intervalMonths: months ? Number(months) : null };
    try {
      await save.mutateAsync(existing ? { id: existing.id, input: { ...input, isActive } } : { input });
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={value !== null} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{existing ? t('fleet.serviceTypes.edit') : t('fleet.serviceTypes.new')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label={t('fleet.serviceTypes.name')} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label={t('fleet.plans.intervalKm')}>
              <Input type="number" value={km} onChange={(e) => setKm(e.target.value)} />
            </Field>
            <Field label={t('fleet.plans.intervalMonths')}>
              <Input type="number" value={months} onChange={(e) => setMonths(e.target.value)} />
            </Field>
          </div>
          {existing ? (
            <Label className="flex items-center gap-2 font-normal">
              <Checkbox checked={isActive} onCheckedChange={(c) => setIsActive(c === true)} />
              {t('common.active')}
            </Label>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={!name.trim() || save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
