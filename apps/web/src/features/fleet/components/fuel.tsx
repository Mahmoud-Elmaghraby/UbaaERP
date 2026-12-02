import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Plus, Settings2 } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { FleetStationBillDto, FuelPaymentMethodDto, VehicleFuelLogDto } from '@erp-platform/contracts';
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
  PageHeader,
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  toast,
} from '@erp-platform/ui';

import { FLEET } from '../../../lib/permissions';
import { decimalToMinorUnits, minorUnitsToDecimalString, sumMinorUnits } from '../../../lib/money';
import { Amount, AMOUNT_CELL } from '../../../components/amount';
import { ServerDocumentList } from '../../../components/list/server-document-list';
import { SelectFilter } from '../../../components/list/select-filter';
import { TreasurySelect } from '../../../components/document/treasury-select';
import { SupplierPicker } from '../../purchases/lib/supplier-picker';
import { useBaseCurrency } from '../../settings/queries';
import { useTreasuryCategories } from '../../treasury/api/queries';
import {
  useCreateFuelLog,
  useCreateStationBill,
  useFleetSettings,
  useFuelDefaults,
  useFuelLogs,
  useFuelSummary,
  useSaveFleetSettings,
  useStationBill,
  useVehicles,
  useVoidFuelLog,
  useVoidStationBill,
} from '../api/queries';
import { fleetError, formatKm, todayIso } from './fleet-common';
import { Field } from './vehicle-form-dialog';

/**
 * Light fleet, part 2 (migration 0161): the fuel log (FL-) paid from a treasury (default: the driver's custody)
 * or on a station's account, consumption per vehicle, the stations' bills (SB-) and the fleet cost settings.
 */

const RECORD_FUEL = [FLEET.servicesManage, FLEET.fuelRecord];
const NO_FILLS: VehicleFuelLogDto[] = [];

function firstOfMonth(): string {
  return `${todayIso().slice(0, 8)}01`;
}

function safeMinor(text: string): string | null {
  try {
    return text.trim() ? decimalToMinorUnits(text.trim()) : null;
  } catch {
    return null;
  }
}

// ── the fuel log ─────────────────────────────────────────────────────────────

type FuelTab = 'all' | 'posted' | 'unbilled' | 'voided';
const FUEL_TABS: readonly FuelTab[] = ['all', 'posted', 'unbilled', 'voided'];
const FUEL_FILTER_KEYS = ['vehicle'] as const;
const fuelTabQuery = (tab: FuelTab) => (tab === 'all' ? {} : tab === 'unbilled' ? { unbilled: true } : { status: tab });

/**
 * The fuel log of one vehicle, or of the whole fleet — server-paged (gap #59): tabs posted / on account not billed
 * yet / voided with counts, vehicle and station filters (fleet-wide), date and branch filters, search by number /
 * plate / station / driver, totals of the posted fill-ups, Excel export.
 */
export function FuelLogsSection({ vehicleId }: { vehicleId?: string }) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [voiding, setVoiding] = useState<VehicleFuelLogDto | null>(null);
  const { data: vehicles = [] } = useVehicles({ includeRetired: true });
  const vehicleOptions = useMemo(() => vehicles.map((v) => ({ id: v.id, name: `${v.plateNumber} · ${v.code}` })), [vehicles]);
  const baseQuery = useMemo(() => (vehicleId ? { vehicleId } : undefined), [vehicleId]);
  const fleetWide = !vehicleId;

  const columns = useMemo<ColumnDef<VehicleFuelLogDto>[]>(
    () => [
      { id: 'number', header: t('fleet.fuel.number'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.number}</span> },
      { id: 'date', header: t('fleet.fuel.date'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.fuelDate}</span> },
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
            } satisfies ColumnDef<VehicleFuelLogDto>,
          ]
        : []),
      { id: 'liters', header: t('fleet.fuel.liters'), cell: ({ row }) => <span className="tabular-nums">{formatKm(row.original.liters)}</span> },
      {
        id: 'amount',
        header: () => <div className={AMOUNT_CELL}>{t('fleet.fuel.amount')}</div>,
        cell: ({ row }) => (
          <div className={`${AMOUNT_CELL} ${row.original.status === 'voided' ? 'text-muted-foreground line-through' : ''}`}>
            <Amount value={row.original.amount.amountMinorUnits} currency={row.original.amount.currency} />
          </div>
        ),
      },
      { id: 'odometer', header: t('fleet.fields.odometer'), cell: ({ row }) => <span className="tabular-nums">{formatKm(row.original.odometer)}</span> },
      {
        id: 'kmPerLiter',
        header: t('fleet.fuel.kmPerLiter'),
        cell: ({ row }) => <span className="tabular-nums">{row.original.kmPerLiter !== null ? row.original.kmPerLiter.toFixed(2) : '—'}</span>,
      },
      {
        id: 'paidBy',
        header: t('fleet.fuel.paidBy'),
        cell: ({ row }) => {
          const f = row.original;
          return f.paymentMethod === 'treasury' ? (
            f.treasuryName
          ) : (
            <span className="flex flex-wrap items-center gap-1">
              <Badge variant="neutral">{t('fleet.fuel.onAccount')}</Badge>
              {f.supplierName}
              {f.stationBillNumber ? <span className="font-mono text-xs text-muted-foreground">({f.stationBillNumber})</span> : null}
            </span>
          );
        },
      },
      { id: 'driver', header: t('fleet.fuel.driver'), cell: ({ row }) => row.original.driverName ?? '—' },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => {
          const f = row.original;
          return (
            <div className="text-end">
              {f.status === 'voided' ? (
                <Badge variant="neutral">{t('fleet.fuel.voided')}</Badge>
              ) : f.stationBillId ? null : (
                <Can permission={FLEET.servicesManage}>
                  <Button variant="ghost" size="sm" onClick={() => setVoiding(f)}>
                    {t('fleet.fuel.void')}
                  </Button>
                </Can>
              )}
            </div>
          );
        },
      },
    ],
    [t, fleetWide],
  );

  return (
    <div className="grid gap-3">
      <Can permission={RECORD_FUEL}>
        <div>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus />
            {t('fleet.fuel.new')}
          </Button>
        </div>
      </Can>
      <ServerDocumentList<VehicleFuelLogDto, FuelTab>
        embedded
        title={t('fleet.fuel.log')}
        path="/vehicle-fuel-logs"
        queryKey={['fleet', 'fuel']}
        tabs={FUEL_TABS}
        tabLabel={(tab) => t(`fleet.fuel.tabs.${tab}`)}
        tabQuery={fuelTabQuery}
        baseQuery={baseQuery}
        partyKey={fleetWide ? 'supplierId' : undefined}
        extraFilterKeys={fleetWide ? FUEL_FILTER_KEYS : undefined}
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
        searchPlaceholder={t('fleet.fuel.search')}
        totals={{ count: (count) => t('fleet.fuel.count', { count }) }}
        exportSpec={{
          fileName: 'fuel-log',
          header: [
            t('fleet.fuel.number'),
            t('fleet.fuel.date'),
            t('fleet.vehicle'),
            t('fleet.fuel.liters'),
            t('fleet.fuel.amount'),
            t('fleet.fields.odometer'),
            t('fleet.fuel.kmPerLiter'),
            t('fleet.fuel.paidBy'),
            t('fleet.fuel.driver'),
            t('common.status'),
          ],
          row: (f) => [
            f.number,
            f.fuelDate,
            f.vehiclePlate,
            f.liters,
            Number(minorUnitsToDecimalString(f.amount.amountMinorUnits)),
            f.odometer,
            f.kmPerLiter,
            f.paymentMethod === 'treasury' ? (f.treasuryName ?? '') : `${t('fleet.fuel.onAccount')} ${f.supplierName ?? ''}`,
            f.driverName ?? '',
            f.status === 'voided' ? t('fleet.fuel.voided') : '',
          ],
        }}
      />
      <FuelLogDialog vehicleId={vehicleId} open={creating} onClose={() => setCreating(false)} />
      <VoidFuelDialog log={voiding} onClose={() => setVoiding(null)} />
    </div>
  );
}

function FuelLogDialog({ vehicleId, open, onClose }: { vehicleId?: string; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const currency = useBaseCurrency();
  const create = useCreateFuelLog();
  const { data: vehicles = [] } = useVehicles({});
  const [vehicle, setVehicle] = useState('');
  const { data: defaults } = useFuelDefaults(open && vehicle ? vehicle : undefined);
  const [date, setDate] = useState(todayIso());
  const [liters, setLiters] = useState('');
  const [amount, setAmount] = useState('');
  const [odometer, setOdometer] = useState('');
  const [station, setStation] = useState('');
  const [method, setMethod] = useState<FuelPaymentMethodDto>('treasury');
  const [treasuryId, setTreasuryId] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!open) return;
    setVehicle(vehicleId ?? '');
    setDate(todayIso());
    setLiters('');
    setAmount('');
    setOdometer('');
    setStation('');
    setMethod('treasury');
    setSupplierId(null);
    setNotes('');
  }, [open, vehicleId]);

  // The driver's custody is the default box (owner's design).
  useEffect(() => {
    if (defaults?.treasuryId) setTreasuryId(defaults.treasuryId);
  }, [defaults?.treasuryId]);

  const amountMinor = safeMinor(amount);
  const pricePerLiter = amountMinor && Number(liters) > 0 ? (Number(amountMinor) / 100 / Number(liters)).toFixed(2) : null;

  async function submit() {
    if (!vehicle) {
      toast.error(t('fleet.services.pickVehicle'));
      return;
    }
    if (!(Number(liters) > 0) || !amountMinor || amountMinor === '0') {
      toast.error(t('fleet.fuel.litersAmountRequired'));
      return;
    }
    if (method === 'treasury' ? !treasuryId : !supplierId) {
      toast.error(t(method === 'treasury' ? 'fleet.fuel.pickTreasury' : 'fleet.fuel.pickStation'));
      return;
    }
    try {
      await create.mutateAsync({
        vehicleId: vehicle,
        fuelDate: date,
        liters: Number(liters),
        amountMinorUnits: amountMinor,
        odometer: odometer ? Number(odometer) : null,
        stationName: station.trim() || null,
        paymentMethod: method,
        treasuryId: method === 'treasury' ? treasuryId : null,
        supplierId: method === 'account' ? supplierId : null,
        notes: notes.trim() || null,
      });
      toast.success(t('fleet.form.saved'));
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('fleet.fuel.new')}</DialogTitle>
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
          <Field label={t('fleet.fuel.date')} required>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={t('fleet.fuel.liters')} required>
            <Input inputMode="decimal" value={liters} onChange={(e) => setLiters(e.target.value)} />
          </Field>
          <Field label={t('fleet.fuel.amount')} required hint={pricePerLiter ? t('fleet.fuel.pricePerLiter', { price: pricePerLiter }) : undefined}>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.odometer')} hint={defaults ? t('fleet.fuel.lastOdometer', { km: formatKm(defaults.odometer) }) : undefined}>
            <Input type="number" value={odometer} onChange={(e) => setOdometer(e.target.value)} />
          </Field>
          <Field label={t('fleet.fuel.station')}>
            <Input value={station} onChange={(e) => setStation(e.target.value)} />
          </Field>
        </div>
        {defaults ? (
          <p className="text-sm text-muted-foreground">
            {t(defaults.treasuryId ? 'fleet.fuel.driverIs' : 'fleet.fuel.driverNoCustody', { name: defaults.driverName ?? t('fleet.fuel.noDriver') })}
          </p>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('fleet.fuel.paymentMethod')} required>
            <Select value={method} onValueChange={(v) => setMethod(v as FuelPaymentMethodDto)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="treasury">{t('fleet.fuel.methods.treasury')}</SelectItem>
                <SelectItem value="account">{t('fleet.fuel.methods.account')}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {method === 'treasury' ? (
            <TreasurySelect value={treasuryId} onChange={setTreasuryId} currency={currency} direction="withdraw" label={t('fleet.fuel.treasury')} />
          ) : (
            <Field label={t('fleet.fuel.stationSupplier')} required hint={t('fleet.fuel.onAccountHint')}>
              <SupplierPicker value={supplierId} onChange={(id) => setSupplierId(id)} />
            </Field>
          )}
        </div>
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

/** A reason (and the date of the mirror entry) for voiding a fleet money document. */
export function VoidCostDialog({
  open,
  title,
  pending,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  pending: boolean;
  onSubmit: (input: { reason: string; date?: string }) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  useEffect(() => {
    if (open) {
      setReason('');
      setDate('');
    }
  }, [open]);

  async function submit() {
    if (!reason.trim()) return;
    try {
      await onSubmit({ reason: reason.trim(), ...(date ? { date } : {}) });
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <Field label={t('fleet.services.voidReason')} required>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label={t('fleet.costs.voidDate')} hint={t('fleet.costs.voidDateHint')}>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" onClick={submit} disabled={!reason.trim() || pending}>
            {t('fleet.services.void')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function VoidFuelDialog({ log, onClose }: { log: VehicleFuelLogDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const voidLog = useVoidFuelLog();
  return (
    <VoidCostDialog
      open={log !== null}
      title={t('fleet.fuel.voidTitle', { number: log?.number ?? '' })}
      pending={voidLog.isPending}
      onSubmit={async (input) => {
        if (log) await voidLog.mutateAsync({ id: log.id, ...input });
      }}
      onClose={onClose}
    />
  );
}

/** Consumption per vehicle over a period. */
function FuelSummary() {
  const { t } = useTranslation();
  const currency = useBaseCurrency();
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(todayIso());
  const { data: rows = [] } = useFuelSummary({ from, to });
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('fleet.costs.from')}>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={t('fleet.costs.to')}>
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('fleet.vehicle')}</TableHead>
            <TableHead>{t('fleet.fuel.fillUps')}</TableHead>
            <TableHead>{t('fleet.fuel.liters')}</TableHead>
            <TableHead>{t('fleet.fuel.amount')}</TableHead>
            <TableHead>{t('fleet.fuel.distance')}</TableHead>
            <TableHead>{t('fleet.fuel.kmPerLiter')}</TableHead>
            <TableHead>{t('fleet.fuel.costPerKm')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="py-6 text-center text-sm text-muted-foreground">
                {t('fleet.fuel.empty')}
              </TableCell>
            </TableRow>
          ) : null}
          {rows.map((r) => (
            <TableRow key={r.vehicleId}>
              <TableCell>
                <Link className="text-primary hover:underline" to={`/fleet/vehicles/${r.vehicleId}`}>
                  {r.vehiclePlate}
                </Link>
              </TableCell>
              <TableCell className="tabular-nums">{r.fillUps}</TableCell>
              <TableCell className="tabular-nums">{formatKm(r.liters)}</TableCell>
              <TableCell>
                <Amount value={r.amount.amountMinorUnits} currency={r.amount.currency} />
              </TableCell>
              <TableCell className="tabular-nums">{formatKm(r.distanceKm)}</TableCell>
              <TableCell className="tabular-nums">{r.kmPerLiter !== null ? r.kmPerLiter.toFixed(2) : '—'}</TableCell>
              <TableCell>
                <Amount value={r.costPerKmMinorUnits} currency={currency} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">{t('fleet.fuel.consumptionHint')}</p>
    </div>
  );
}

/** /fleet/fuel — the fleet's fuel log and consumption. */
export function FuelPage() {
  const { t } = useTranslation();
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <div className="grid gap-4">
      <PageHeader
        title={t('fleet.fuel.title')}
        description={t('fleet.fuel.subtitle')}
        actions={
          <Can permission={FLEET.manage}>
            <Button variant="outline" onClick={() => setSettingsOpen(true)}>
              <Settings2 />
              {t('fleet.costs.settings')}
            </Button>
          </Can>
        }
      />
      <Tabs defaultValue="log">
        <TabsList>
          <TabsTrigger value="log">{t('fleet.fuel.log')}</TabsTrigger>
          <TabsTrigger value="summary">{t('fleet.fuel.consumption')}</TabsTrigger>
        </TabsList>
        <TabsContent value="log">
          <Card>
            <CardContent className="p-4">
              <FuelLogsSection />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="summary">
          <Card>
            <CardContent className="p-4">
              <FuelSummary />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <FleetSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}

/** Which treasury expense item fuel, maintenance and licences post to. */
function FleetSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { data: settings } = useFleetSettings();
  const { data: categories = [] } = useTreasuryCategories('expense');
  const save = useSaveFleetSettings();
  const [form, setForm] = useState({ fuel: '', maintenance: '', licence: '', rent: '' });
  useEffect(() => {
    if (open && settings) {
      setForm({
        fuel: settings.fuelCategoryId ?? '',
        maintenance: settings.maintenanceCategoryId ?? '',
        licence: settings.licenceCategoryId ?? '',
        rent: settings.rentCategoryId ?? '',
      });
    }
  }, [open, settings]);
  const active = categories.filter((c) => c.isActive);

  async function submit() {
    try {
      await save.mutateAsync({
        ...(form.fuel ? { fuelCategoryId: form.fuel } : {}),
        ...(form.maintenance ? { maintenanceCategoryId: form.maintenance } : {}),
        ...(form.licence ? { licenceCategoryId: form.licence } : {}),
        ...(form.rent ? { rentCategoryId: form.rent } : {}),
      });
      toast.success(t('fleet.form.saved'));
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const picker = (key: keyof typeof form, label: string) => (
    <Field label={label}>
      <Select value={form[key] || undefined} onValueChange={(v) => setForm({ ...form, [key]: v })}>
        <SelectTrigger>
          <SelectValue placeholder={t('fleet.costs.pickCategory')} />
        </SelectTrigger>
        <SelectContent>
          {active.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fleet.costs.settings')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t('fleet.costs.settingsHint')}</p>
        {picker('fuel', t('fleet.costs.fuelCategory'))}
        {picker('maintenance', t('fleet.costs.maintenanceCategory'))}
        {picker('licence', t('fleet.costs.licenceCategory'))}
        {picker('rent', t('fleet.costs.rentCategory'))}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── stations' bills ──────────────────────────────────────────────────────────

type BillTab = 'all' | 'posted' | 'voided';
const BILL_TABS: readonly BillTab[] = ['all', 'posted', 'voided'];

/**
 * /fleet/station-bills — a station's monthly bill matched against its on-account fill-ups. Server-paged (gap #59):
 * tabs posted / voided with counts, station, bill date and branch filters, search by number / station / the
 * station's invoice number, totals of the posted bills, Excel export.
 */
export function StationBillsPage() {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const columns = useMemo<ColumnDef<FleetStationBillDto>[]>(
    () => [
      { id: 'number', header: t('fleet.bills.number'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.number}</span> },
      { id: 'date', header: t('fleet.bills.date'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.billDate}</span> },
      { id: 'station', header: t('fleet.bills.station'), cell: ({ row }) => row.original.supplierName },
      { id: 'stationInvoice', header: t('fleet.bills.stationInvoice'), cell: ({ row }) => row.original.supplierInvoiceNumber ?? '—' },
      {
        id: 'period',
        header: t('fleet.bills.period'),
        cell: ({ row }) => (
          <span className="whitespace-nowrap">
            {row.original.periodFrom} → {row.original.periodTo}
          </span>
        ),
      },
      { id: 'fillUps', header: t('fleet.fuel.fillUps'), cell: ({ row }) => <span className="tabular-nums">{row.original.fillUpCount}</span> },
      {
        id: 'total',
        header: () => <div className={AMOUNT_CELL}>{t('fleet.bills.total')}</div>,
        cell: ({ row }) => (
          <div className={`${AMOUNT_CELL} ${row.original.status === 'voided' ? 'text-muted-foreground line-through' : ''}`}>
            <Amount value={row.original.total.amountMinorUnits} currency={row.original.total.currency} />
          </div>
        ),
      },
      {
        id: 'status',
        header: '',
        cell: ({ row }) => (row.original.status === 'voided' ? <Badge variant="neutral">{t('fleet.fuel.voided')}</Badge> : null),
      },
    ],
    [t],
  );

  const newButton = (
    <Can permission={FLEET.servicesManage}>
      <Button onClick={() => setCreating(true)}>
        <Plus />
        {t('fleet.bills.new')}
      </Button>
    </Can>
  );

  return (
    <>
      <ServerDocumentList<FleetStationBillDto, BillTab>
        title={t('fleet.bills.title')}
        description={t('fleet.bills.subtitle')}
        newButton={newButton}
        path="/fleet-station-bills"
        queryKey={['fleet', 'station-bills']}
        tabs={BILL_TABS}
        tabLabel={(tab) => t(`fleet.bills.tabs.${tab}`)}
        partyKey="supplierId"
        columns={columns}
        searchPlaceholder={t('fleet.bills.search')}
        onRowClick={(bill) => setOpenId(bill.id)}
        totals={{ count: (count) => t('fleet.bills.count', { count }) }}
        exportSpec={{
          fileName: 'station-bills',
          header: [
            t('fleet.bills.number'),
            t('fleet.bills.date'),
            t('fleet.bills.station'),
            t('fleet.bills.stationInvoice'),
            t('fleet.bills.period'),
            t('fleet.fuel.fillUps'),
            t('fleet.bills.total'),
            t('common.status'),
          ],
          row: (b) => [
            b.number,
            b.billDate,
            b.supplierName,
            b.supplierInvoiceNumber ?? '',
            `${b.periodFrom} → ${b.periodTo}`,
            b.fillUpCount,
            Number(minorUnitsToDecimalString(b.total.amountMinorUnits)),
            t(`fleet.bills.tabs.${b.status}`),
          ],
        }}
      />
      <NewStationBillDialog open={creating} onClose={() => setCreating(false)} onCreated={(bill) => setOpenId(bill.id)} />
      <StationBillDialog id={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

function NewStationBillDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (bill: FleetStationBillDto) => void }) {
  const { t } = useTranslation();
  const currency = useBaseCurrency();
  const create = useCreateStationBill();
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(todayIso());
  const [billDate, setBillDate] = useState(todayIso());
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [stationTotal, setStationTotal] = useState('');
  const [notes, setNotes] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { data: fillsData } = useFuelLogs({ supplierId: supplierId ?? undefined, from, to, unbilled: true }, open && Boolean(supplierId));
  // A stable list: a fresh `[]` each render would re-run the selection effect below forever.
  const fills = useMemo(() => fillsData ?? NO_FILLS, [fillsData]);

  useEffect(() => {
    if (!open) return;
    setSupplierId(null);
    setFrom(firstOfMonth());
    setTo(todayIso());
    setBillDate(todayIso());
    setInvoiceNumber('');
    setStationTotal('');
    setNotes('');
  }, [open]);
  // Every open fill-up of the station in the period starts ticked.
  useEffect(() => setSelected(new Set(fills.map((f) => f.id))), [fills]);

  const total = useMemo(() => sumMinorUnits(fills.filter((f) => selected.has(f.id)).map((f) => f.amount.amountMinorUnits)), [fills, selected]);
  const stationMinor = safeMinor(stationTotal);
  const difference = stationMinor ? (BigInt(stationMinor) - BigInt(total)).toString() : null;

  async function submit() {
    if (!supplierId || selected.size === 0) {
      toast.error(t('fleet.bills.pickFills'));
      return;
    }
    try {
      const bill = await create.mutateAsync({
        supplierId,
        billDate,
        periodFrom: from,
        periodTo: to,
        supplierInvoiceNumber: invoiceNumber.trim() || null,
        fuelLogIds: [...selected],
        stationTotalMinorUnits: stationMinor && stationMinor !== '0' ? stationMinor : null,
        notes: notes.trim() || null,
      });
      toast.success(t('fleet.bills.posted'));
      onClose();
      onCreated(bill);
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('fleet.bills.new')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('fleet.bills.station')} required>
            <SupplierPicker value={supplierId} onChange={(id) => setSupplierId(id)} />
          </Field>
          <Field label={t('fleet.costs.from')} required>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label={t('fleet.costs.to')} required>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label={t('fleet.bills.date')} required>
            <Input type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
          </Field>
          <Field label={t('fleet.bills.stationInvoice')}>
            <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
          </Field>
          <Field label={t('fleet.bills.stationTotal')} hint={t('fleet.bills.stationTotalHint')}>
            <Input inputMode="decimal" value={stationTotal} onChange={(e) => setStationTotal(e.target.value)} />
          </Field>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              <TableHead>{t('fleet.fuel.number')}</TableHead>
              <TableHead>{t('fleet.fuel.date')}</TableHead>
              <TableHead>{t('fleet.vehicle')}</TableHead>
              <TableHead>{t('fleet.fuel.liters')}</TableHead>
              <TableHead>{t('fleet.fuel.amount')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {fills.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-6 text-center text-sm text-muted-foreground">
                  {supplierId ? t('fleet.bills.noOpenFills') : t('fleet.bills.pickStationFirst')}
                </TableCell>
              </TableRow>
            ) : null}
            {fills.map((f) => (
              <TableRow key={f.id}>
                <TableCell>
                  <Checkbox checked={selected.has(f.id)} onCheckedChange={(c) => toggle(f.id, c === true)} />
                </TableCell>
                <TableCell className="font-mono text-xs">{f.number}</TableCell>
                <TableCell className="whitespace-nowrap">{f.fuelDate}</TableCell>
                <TableCell>{f.vehiclePlate}</TableCell>
                <TableCell className="tabular-nums">{formatKm(f.liters)}</TableCell>
                <TableCell>
                  <Amount value={f.amount.amountMinorUnits} currency={f.amount.currency} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="flex flex-wrap items-center justify-end gap-4 text-sm">
          <span>
            {t('fleet.bills.selectedTotal')}: <Amount value={total} currency={currency} />
          </span>
          {difference !== null ? (
            <span className={difference === '0' ? 'text-emerald-600' : 'text-destructive'}>
              {t('fleet.bills.difference')}: <Amount value={difference} currency={currency} />
            </span>
          ) : null}
        </div>
        <Field label={t('fleet.fields.notes')}>
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={create.isPending || selected.size === 0 || (difference !== null && difference !== '0')}>
            {t('fleet.bills.post')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StationBillDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { data: bill } = useStationBill(id);
  const voidBill = useVoidStationBill();
  const [voiding, setVoiding] = useState(false);

  return (
    <Dialog open={id !== null} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t('fleet.bills.title')} {bill?.number ?? ''}
          </DialogTitle>
        </DialogHeader>
        {bill ? (
          <div className="grid gap-3">
            <div className="grid gap-2 text-sm sm:grid-cols-3">
              <span>
                {t('fleet.bills.station')}: <strong>{bill.supplierName}</strong>
              </span>
              <span>
                {t('fleet.bills.stationInvoice')}: {bill.supplierInvoiceNumber ?? '—'}
              </span>
              <span>
                {t('fleet.bills.period')}: {bill.periodFrom} → {bill.periodTo}
              </span>
              <span>
                {t('fleet.bills.total')}: <Amount value={bill.total.amountMinorUnits} currency={bill.total.currency} />
              </span>
              {bill.status === 'voided' ? (
                <span className="text-destructive">
                  {t('fleet.bills.voidedOn', { date: bill.voidDate ?? '' })} — {bill.voidReason}
                </span>
              ) : null}
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('fleet.fuel.number')}</TableHead>
                  <TableHead>{t('fleet.fuel.date')}</TableHead>
                  <TableHead>{t('fleet.vehicle')}</TableHead>
                  <TableHead>{t('fleet.fuel.liters')}</TableHead>
                  <TableHead>{t('fleet.fuel.amount')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bill.fillUps.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell className="font-mono text-xs">{f.number}</TableCell>
                    <TableCell className="whitespace-nowrap">{f.fuelDate}</TableCell>
                    <TableCell>{f.vehiclePlate}</TableCell>
                    <TableCell className="tabular-nums">{formatKm(f.liters)}</TableCell>
                    <TableCell>
                      <Amount value={f.amount.amountMinorUnits} currency={f.amount.currency} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {bill.status === 'posted' ? (
              <div className="flex justify-end">
                <Can permission={FLEET.servicesManage}>
                  <Button variant="destructive" onClick={() => setVoiding(true)}>
                    {t('fleet.bills.void')}
                  </Button>
                </Can>
              </div>
            ) : null}
          </div>
        ) : null}
        <VoidCostDialog
          open={voiding}
          title={t('fleet.bills.voidTitle', { number: bill?.number ?? '' })}
          pending={voidBill.isPending}
          onSubmit={async (input) => {
            if (bill) await voidBill.mutateAsync({ id: bill.id, ...input });
          }}
          onClose={() => setVoiding(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
