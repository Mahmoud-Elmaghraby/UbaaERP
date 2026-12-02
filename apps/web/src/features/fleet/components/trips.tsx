import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Plus, Route, Trash2 } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { TripDeliveryDto, VehicleDto, VehicleTripDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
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
  useFeatureChecker,
} from '@erp-platform/ui';

import { FLEET } from '../../../lib/permissions';
import { PrintButton } from '../../../components/printing/print-button';
import { ServerDocumentList } from '../../../components/list/server-document-list';
import { SelectFilter } from '../../../components/list/select-filter';
import { useSalesReps } from '../../sales/api/sales-reps/queries';
import {
  useAddTripDeliveries,
  useCancelTrip,
  useCreateTrip,
  useFleetOptions,
  useMarkTripDelivery,
  useRemoveTripDelivery,
  useReturnTrip,
  useTakeTripOut,
  useTrip,
  useTripDeliveryCandidates,
  useVehicles,
} from '../api/queries';
import { fleetError, formatKm, NONE, todayIso } from './fleet-common';
import { Field } from './vehicle-form-dialog';

/**
 * Light fleet, part 3b (migration 0163): vehicle trips (TR-) — the movement log with optional delivery notes, the
 * manifest, and each note marked delivered / returned. No money on a trip.
 */

const DRIVE = [FLEET.tripsManage, FLEET.tripsDrive];

function TripStatusBadge({ status }: { status: VehicleTripDto['status'] }) {
  const { t } = useTranslation();
  const variant = status === 'out' ? 'warning' : status === 'returned' ? 'success' : status === 'planned' ? 'info' : 'neutral';
  return <Badge variant={variant}>{t(`fleet.trips.status.${status}`)}</Badge>;
}

function ResultBadge({ result }: { result: TripDeliveryDto['result'] }) {
  const { t } = useTranslation();
  const variant = result === 'delivered' ? 'success' : result === 'returned' ? 'danger' : 'neutral';
  return <Badge variant={variant}>{t(`fleet.trips.result.${result}`)}</Badge>;
}

function formatTime(at: Date | string | null): string {
  if (!at) return '—';
  const d = new Date(at);
  return `${todayIsoOf(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function todayIsoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseKm(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() && Number.isFinite(value) && value >= 0 ? value : null;
}

type TripTab = 'all' | VehicleTripDto['status'];
const TRIP_TABS: readonly TripTab[] = ['all', 'planned', 'out', 'returned', 'cancelled'];
const TRIP_FILTER_KEYS = ['vehicle'] as const;

/**
 * The trips, server-paged (gap #59): status tabs with counts, vehicle (fleet-wide list), date and branch filters,
 * search by number / plate / driver / route / rep, Excel export. A driver only gets his own trips (in SQL). A row
 * opens the trip.
 */
function TripsList({ vehicleId, embedded, newButton, onOpen }: { vehicleId?: string; embedded?: boolean; newButton?: ReactNode; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const { data: vehicles = [] } = useVehicles({ includeRetired: true });
  const vehicleOptions = useMemo(() => vehicles.map((v) => ({ id: v.id, name: `${v.plateNumber} · ${v.code}` })), [vehicles]);
  const showVehicle = !vehicleId;
  const baseQuery = useMemo(() => (vehicleId ? { vehicleId } : undefined), [vehicleId]);
  const columns = useMemo<ColumnDef<VehicleTripDto>[]>(
    () => [
      { id: 'number', header: t('fleet.trips.number'), cell: ({ row }) => <span className="font-medium text-primary">{row.original.number}</span> },
      { id: 'date', header: t('fleet.trips.date'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.tripDate}</span> },
      ...(showVehicle
        ? [
            {
              id: 'vehicle',
              header: t('fleet.vehicle'),
              cell: ({ row }) => (
                <Link className="text-primary hover:underline" to={`/fleet/vehicles/${row.original.vehicleId}`} onClick={(e) => e.stopPropagation()}>
                  {row.original.vehiclePlate}
                </Link>
              ),
            } satisfies ColumnDef<VehicleTripDto>,
          ]
        : []),
      { id: 'driver', header: t('fleet.fields.driver'), cell: ({ row }) => row.original.driverName },
      { id: 'route', header: t('fleet.trips.route'), cell: ({ row }) => row.original.route ?? '—' },
      {
        id: 'deliveries',
        header: t('fleet.trips.deliveries'),
        cell: ({ row }) => (
          <span className="whitespace-nowrap">
            {row.original.deliveryCount === 0
              ? '—'
              : t('fleet.trips.deliveriesSummary', { count: row.original.deliveryCount, delivered: row.original.deliveredCount, returned: row.original.returnedCount })}
          </span>
        ),
      },
      {
        id: 'distance',
        header: t('fleet.trips.distance'),
        cell: ({ row }) => (row.original.distanceKm !== null ? `${formatKm(row.original.distanceKm)} ${t('fleet.km')}` : '—'),
      },
      { id: 'status', header: t('common.status'), cell: ({ row }) => <TripStatusBadge status={row.original.status} /> },
    ],
    [t, showVehicle],
  );
  return (
    <ServerDocumentList<VehicleTripDto, TripTab>
      embedded={embedded}
      title={t('fleet.trips.title')}
      description={t('fleet.trips.subtitle')}
      newButton={newButton}
      path="/vehicle-trips"
      queryKey={['fleet', 'trips']}
      tabs={TRIP_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`fleet.trips.status.${tab}`))}
      baseQuery={baseQuery}
      extraFilterKeys={showVehicle ? TRIP_FILTER_KEYS : undefined}
      extraQuery={showVehicle ? (params) => ({ vehicleId: params.get('vehicle') ?? undefined }) : undefined}
      toolbarExtra={
        showVehicle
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
      branchColumn={false}
      branches={showVehicle}
      columns={columns}
      searchPlaceholder={t('fleet.trips.search')}
      onRowClick={(trip) => onOpen(trip.id)}
      empty={{ icon: <Route />, title: t('fleet.trips.none'), description: t('fleet.trips.subtitle') }}
      exportSpec={{
        fileName: 'vehicle-trips',
        header: [
          t('fleet.trips.number'),
          t('fleet.trips.date'),
          t('fleet.vehicle'),
          t('fleet.fields.driver'),
          t('fleet.trips.route'),
          t('fleet.trips.deliveries'),
          t('fleet.trips.distance'),
          t('common.status'),
        ],
        row: (trip) => [
          trip.number,
          trip.tripDate,
          trip.vehiclePlate,
          trip.driverName,
          trip.route ?? '',
          trip.deliveryCount,
          trip.distanceKm,
          t(`fleet.trips.status.${trip.status}`),
        ],
      }}
    />
  );
}

/** The trips tab on a vehicle's page. */
export function VehicleTripsSection({ vehicle }: { vehicle: VehicleDto }) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <div className="grid gap-3">
      <Can permission={FLEET.tripsManage}>
        <div>
          <Button onClick={() => setCreating(true)} disabled={vehicle.status !== 'active'}>
            <Plus />
            {t('fleet.trips.new')}
          </Button>
        </div>
      </Can>
      <TripsList vehicleId={vehicle.id} embedded onOpen={setOpenId} />
      <TripFormDialog open={creating} vehicleId={vehicle.id} onClose={() => setCreating(false)} onCreated={setOpenId} />
      <TripDialog id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

export function TripsPage() {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const newButton = (
    <Can permission={FLEET.tripsManage}>
      <Button onClick={() => setCreating(true)}>
        <Plus />
        {t('fleet.trips.new')}
      </Button>
    </Can>
  );
  return (
    <>
      <TripsList newButton={newButton} onOpen={setOpenId} />
      <TripFormDialog open={creating} onClose={() => setCreating(false)} onCreated={setOpenId} />
      <TripDialog id={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

/** A person: an employee from the list, or a name typed in. */
function PersonField({ label, employeeId, name, onEmployee, onName, allowNone, placeholder }: {
  label: string;
  placeholder: string;
  employeeId: string;
  name: string;
  onEmployee: (id: string) => void;
  onName: (name: string) => void;
  allowNone?: boolean;
}) {
  const { t } = useTranslation();
  const { data: options } = useFleetOptions();
  return (
    <div className="grid gap-2">
      <Field label={label}>
        <Select value={employeeId} onValueChange={onEmployee}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{allowNone ? t('fleet.trips.nameOrNone') : t('fleet.drivers.byName')}</SelectItem>
            {(options?.employees ?? []).map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {employeeId === NONE ? <Input value={name} onChange={(e) => onName(e.target.value)} placeholder={placeholder} /> : null}
    </div>
  );
}

function DeliveryPicker({ vehicleId, selected, onChange }: { vehicleId: string; selected: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const { data: candidates = [], isLoading } = useTripDeliveryCandidates(vehicleId, search);
  const toggle = (id: string, on: boolean) => onChange(on ? [...selected, id] : selected.filter((x) => x !== id));
  return (
    <div className="grid gap-2">
      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('fleet.trips.searchDeliveries')} />
      <div className="max-h-56 overflow-y-auto rounded-md border">
        {isLoading ? (
          <p className="p-3 text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : candidates.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">{t('fleet.trips.noCandidates')}</p>
        ) : (
          candidates.map((c) => (
            <label key={c.id} className="flex cursor-pointer items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0">
              <Checkbox checked={selected.includes(c.id)} onCheckedChange={(v) => toggle(c.id, v === true)} />
              <span className="font-medium">{c.number}</span>
              <span>{c.customerName ?? '—'}</span>
              <span className="text-muted-foreground">{[c.salesOrderNumber, c.deliveryDate, c.warehouseName].filter(Boolean).join(' · ')}</span>
              {selected.includes(c.id) ? <Badge variant="info">{selected.indexOf(c.id) + 1}</Badge> : null}
            </label>
          ))
        )}
      </div>
    </div>
  );
}

function TripFormDialog({ open, vehicleId: fixedVehicle, onClose, onCreated }: { open: boolean; vehicleId?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const hasFeature = useFeatureChecker();
  const deliveriesOn = hasFeature('sales.deliveries');
  const create = useCreateTrip();
  const { data: vehicles = [] } = useVehicles({ status: 'active' });
  const { data: reps = [] } = useSalesReps();
  const [vehicleId, setVehicleId] = useState('');
  const [tripDate, setTripDate] = useState(todayIso());
  const [driverId, setDriverId] = useState<string>('__current__');
  const [driverName, setDriverName] = useState('');
  const [helperId, setHelperId] = useState(NONE);
  const [helperName, setHelperName] = useState('');
  const [repId, setRepId] = useState<string>('__van__');
  const [route, setRoute] = useState('');
  const [purpose, setPurpose] = useState('');
  const [notes, setNotes] = useState('');
  const [deliveryIds, setDeliveryIds] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setVehicleId(fixedVehicle ?? '');
    setTripDate(todayIso());
    setDriverId('__current__');
    setDriverName('');
    setHelperId(NONE);
    setHelperName('');
    setRepId('__van__');
    setRoute('');
    setPurpose('');
    setNotes('');
    setDeliveryIds([]);
  }, [open, fixedVehicle]);

  const vehicle = vehicles.find((v) => v.id === vehicleId);

  async function submit() {
    if (!vehicleId) return;
    try {
      const trip = await create.mutateAsync({
        vehicleId,
        tripDate,
        ...(driverId === '__current__' ? {} : driverId === NONE ? { driverEmployeeId: null, driverName: driverName.trim() || null } : { driverEmployeeId: driverId }),
        helperEmployeeId: helperId === NONE ? null : helperId,
        helperName: helperId === NONE ? helperName.trim() || null : null,
        ...(repId === '__van__' ? {} : { salesRepId: repId === NONE ? null : repId }),
        route: route.trim() || null,
        purpose: purpose.trim() || null,
        notes: notes.trim() || null,
        ...(deliveryIds.length > 0 ? { deliveryIds } : {}),
      });
      toast.success(t('fleet.trips.created', { number: trip.number }));
      onClose();
      onCreated(trip.id);
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('fleet.trips.new')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('fleet.vehicle')} required>
            <Select value={vehicleId} onValueChange={(v) => { setVehicleId(v); setDeliveryIds([]); }} disabled={Boolean(fixedVehicle)}>
              <SelectTrigger>
                <SelectValue placeholder={t('fleet.trips.pickVehicle')} />
              </SelectTrigger>
              <SelectContent>
                {vehicles.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    {v.plateNumber} ({v.code})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('fleet.trips.date')} required>
            <Input type="date" value={tripDate} onChange={(e) => setTripDate(e.target.value)} />
          </Field>
          <div className="grid gap-2">
            <Field label={t('fleet.fields.driver')} required>
              <Select value={driverId} onValueChange={setDriverId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__current__">{vehicle?.driver ? t('fleet.trips.currentDriver', { name: vehicle.driver.name }) : t('fleet.trips.currentDriverNone')}</SelectItem>
                  <SelectItem value={NONE}>{t('fleet.drivers.byName')}</SelectItem>
                  <DriverOptions />
                </SelectContent>
              </Select>
            </Field>
            {driverId === NONE ? <Input value={driverName} onChange={(e) => setDriverName(e.target.value)} placeholder={t('fleet.drivers.name')} /> : null}
          </div>
          <PersonField label={t('fleet.trips.helper')} employeeId={helperId} name={helperName} onEmployee={setHelperId} onName={setHelperName} allowNone placeholder={t('fleet.trips.helperName')} />
          <Field label={t('fleet.trips.rep')} hint={t('fleet.trips.repHint')}>
            <Select value={repId} onValueChange={setRepId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__van__">{t('fleet.trips.vanRep')}</SelectItem>
                <SelectItem value={NONE}>{t('fleet.trips.noRep')}</SelectItem>
                {reps.filter((r) => r.isActive).map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('fleet.trips.route')}>
            <Input value={route} onChange={(e) => setRoute(e.target.value)} placeholder={t('fleet.trips.routeHint')} />
          </Field>
          <Field label={t('fleet.trips.purpose')}>
            <Input value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </Field>
          <Field label={t('fleet.trips.notes')}>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {deliveriesOn && vehicleId ? (
            <div className="sm:col-span-2">
              <Field label={t('fleet.trips.loadDeliveries')} hint={t('fleet.trips.loadHint')}>
                <DeliveryPicker vehicleId={vehicleId} selected={deliveryIds} onChange={setDeliveryIds} />
              </Field>
            </div>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={!vehicleId || create.isPending || (driverId === NONE && !driverName.trim())}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DriverOptions() {
  const { data: options } = useFleetOptions();
  return (
    <>
      {(options?.employees ?? []).map((e) => (
        <SelectItem key={e.id} value={e.id}>
          {e.name}
        </SelectItem>
      ))}
    </>
  );
}

type Step = 'out' | 'return' | 'cancel' | 'load' | null;

/** One trip: its facts, the notes in loading order with their marks, and the next step. */
export function TripDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const hasFeature = useFeatureChecker();
  const { data: trip } = useTrip(id);
  const mark = useMarkTripDelivery();
  const remove = useRemoveTripDelivery();
  const [step, setStep] = useState<Step>(null);

  useEffect(() => setStep(null), [id]);

  async function setResult(deliveryId: string, result: TripDeliveryDto['result']) {
    if (!trip) return;
    try {
      await mark.mutateAsync({ id: trip.id, deliveryId, input: { result } });
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  async function unload(deliveryId: string) {
    if (!trip) return;
    try {
      await remove.mutateAsync({ id: trip.id, deliveryId });
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const facts: [string, string][] = trip
    ? [
        [t('fleet.vehicle'), `${trip.vehiclePlate} (${trip.vehicleCode})`],
        [t('fleet.trips.date'), trip.tripDate],
        [t('fleet.fields.driver'), trip.driverName],
        [t('fleet.trips.helper'), trip.helperName ?? '—'],
        [t('fleet.trips.rep'), trip.salesRepName ?? '—'],
        [t('fleet.trips.route'), trip.route ?? '—'],
        [t('fleet.trips.purpose'), trip.purpose ?? '—'],
        [t('fleet.trips.out'), trip.outAt ? `${formatTime(trip.outAt)}${trip.odometerOut !== null ? ` · ${formatKm(trip.odometerOut)} ${t('fleet.km')}` : ''}` : '—'],
        [t('fleet.trips.in'), trip.inAt ? `${formatTime(trip.inAt)}${trip.odometerIn !== null ? ` · ${formatKm(trip.odometerIn)} ${t('fleet.km')}` : ''}` : '—'],
        [t('fleet.trips.distance'), trip.distanceKm !== null ? `${formatKm(trip.distanceKm)} ${t('fleet.km')}` : '—'],
      ]
    : [];

  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {t('fleet.trips.trip')} {trip?.number ?? ''}
            {trip ? <TripStatusBadge status={trip.status} /> : null}
          </DialogTitle>
        </DialogHeader>
        {!trip ? (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : (
          <div className="grid gap-4">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              {facts.map(([label, value]) => (
                <div key={label} className="flex gap-2">
                  <dt className="text-muted-foreground">{label}:</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {trip.cancelReason ? <p className="text-sm text-destructive">{t('fleet.trips.cancelledBecause', { reason: trip.cancelReason })}</p> : null}
            {trip.notes ? <p className="text-sm text-muted-foreground">{trip.notes}</p> : null}

            <div className="flex flex-wrap gap-2">
              {trip.status === 'planned' ? (
                <>
                  <Can permission={DRIVE}>
                    <Button onClick={() => setStep('out')}>{t('fleet.trips.takeOut')}</Button>
                  </Can>
                  {hasFeature('sales.deliveries') ? (
                    <Can permission={FLEET.tripsManage}>
                      <Button variant="outline" onClick={() => setStep('load')}>
                        <Plus />
                        {t('fleet.trips.loadDeliveries')}
                      </Button>
                    </Can>
                  ) : null}
                  <Can permission={FLEET.tripsManage}>
                    <Button variant="outline" onClick={() => setStep('cancel')}>
                      {t('fleet.trips.cancel')}
                    </Button>
                  </Can>
                </>
              ) : null}
              {trip.status === 'out' ? (
                <Can permission={DRIVE}>
                  <Button onClick={() => setStep('return')}>{t('fleet.trips.bringBack')}</Button>
                </Can>
              ) : null}
              {trip.status !== 'cancelled' ? <PrintButton documentType="vehicle_trip" id={trip.id} /> : null}
            </div>

            {(trip.deliveries ?? []).length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>{t('fleet.trips.deliveryNote')}</TableHead>
                    <TableHead>{t('fleet.trips.customer')}</TableHead>
                    <TableHead>{t('fleet.trips.result.title')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(trip.deliveries ?? []).map((d) => (
                    <TableRow key={d.id}>
                      <TableCell>{d.sequence}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {d.deliveryNumber}
                        {d.salesOrderNumber ? <span className="text-muted-foreground"> · {d.salesOrderNumber}</span> : null}
                      </TableCell>
                      <TableCell>
                        {d.customerName ?? '—'}
                        {d.customerAddress || d.customerPhone ? (
                          <div className="text-xs text-muted-foreground">{[d.customerAddress, d.customerPhone].filter(Boolean).join(' · ')}</div>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <ResultBadge result={d.result} />
                        {d.resultNote ? <div className="text-xs text-muted-foreground">{d.resultNote}</div> : null}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-end">
                        {trip.status === 'out' || trip.status === 'returned' ? (
                          <Can permission={DRIVE}>
                            <div className="flex justify-end gap-1">
                              <Button size="sm" variant={d.result === 'delivered' ? 'secondary' : 'ghost'} onClick={() => setResult(d.deliveryId, 'delivered')} disabled={mark.isPending}>
                                {t('fleet.trips.result.delivered')}
                              </Button>
                              <Button size="sm" variant={d.result === 'returned' ? 'secondary' : 'ghost'} onClick={() => setResult(d.deliveryId, 'returned')} disabled={mark.isPending}>
                                {t('fleet.trips.result.returned')}
                              </Button>
                            </div>
                          </Can>
                        ) : trip.status === 'planned' ? (
                          <Can permission={FLEET.tripsManage}>
                            <Button size="icon" variant="ghost" aria-label={t('common.delete')} onClick={() => unload(d.deliveryId)} disabled={remove.isPending}>
                              <Trash2 />
                            </Button>
                          </Can>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-sm text-muted-foreground">{t('fleet.trips.noDeliveries')}</p>
            )}
          </div>
        )}
        {trip ? <TripStepDialog trip={trip} step={step} onClose={() => setStep(null)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function TripStepDialog({ trip, step, onClose }: { trip: VehicleTripDto; step: Step; onClose: () => void }) {
  const { t } = useTranslation();
  const takeOut = useTakeTripOut();
  const bringBack = useReturnTrip();
  const cancel = useCancelTrip();
  const load = useAddTripDeliveries();
  const [km, setKm] = useState('');
  const [text, setText] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  // Keeps the last step on screen while the dialog closes.
  const [shown, setShown] = useState<Exclude<Step, null>>('out');

  useEffect(() => {
    if (step) setShown(step);
    setKm('');
    setText('');
    setIds([]);
  }, [step]);

  const view = step ?? shown;
  const pending = (trip.deliveries ?? []).filter((d) => d.result === 'pending').length;

  async function submit() {
    try {
      if (view === 'out') await takeOut.mutateAsync({ id: trip.id, input: { odometerOut: parseKm(km) } });
      if (view === 'return') await bringBack.mutateAsync({ id: trip.id, input: { odometerIn: parseKm(km), ...(text.trim() ? { notes: text.trim() } : {}) } });
      if (view === 'cancel') await cancel.mutateAsync({ id: trip.id, reason: text.trim() });
      if (view === 'load') await load.mutateAsync({ id: trip.id, deliveryIds: ids });
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const busy = takeOut.isPending || bringBack.isPending || cancel.isPending || load.isPending;
  const invalid = (view === 'cancel' && !text.trim()) || (view === 'load' && ids.length === 0) || ((view === 'out' || view === 'return') && km.trim() !== '' && parseKm(km) === null);

  return (
    <Dialog open={step !== null} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className={view === 'load' ? 'max-w-2xl' : 'max-w-md'}>
        <DialogHeader>
          <DialogTitle>
            {view === 'out' ? t('fleet.trips.takeOut') : view === 'return' ? t('fleet.trips.bringBack') : view === 'cancel' ? t('fleet.trips.cancel') : t('fleet.trips.loadDeliveries')}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          {view === 'out' || view === 'return' ? (
            <Field label={view === 'out' ? t('fleet.trips.odometerOut') : t('fleet.trips.odometerIn')} hint={t('fleet.trips.odometerHint')}>
              <Input inputMode="decimal" value={km} onChange={(e) => setKm(e.target.value)} placeholder={trip.odometerOut !== null && view === 'return' ? `≥ ${formatKm(trip.odometerOut)}` : undefined} />
            </Field>
          ) : null}
          {view === 'return' && pending > 0 ? <p className="text-sm text-destructive">{t('fleet.trips.pendingWarning', { count: pending })}</p> : null}
          {view === 'return' || view === 'cancel' ? (
            <Field label={view === 'cancel' ? t('fleet.trips.cancelReason') : t('fleet.trips.notes')} required={view === 'cancel'}>
              <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
          ) : null}
          {view === 'load' ? <DeliveryPicker vehicleId={trip.vehicleId} selected={ids} onChange={setIds} /> : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={busy || invalid}>
            {t('common.confirm')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
