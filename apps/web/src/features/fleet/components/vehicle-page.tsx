import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router-dom';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { VehicleDto, VehicleOdometerReadingDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Card,
  CardContent,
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
  useHasPermission,
} from '@erp-platform/ui';

import { FLEET } from '../../../lib/permissions';
import { confirmDialog } from '../../../components/feedback/confirm-dialog';
import { AttachmentsPanel } from '../../attachments/components/attachments-panel';
import { ServerDocumentList } from '../../../components/list/server-document-list';
import {
  useAddOdometerReading,
  useAssignDriver,
  useDeleteOdometerReading,
  useFleetAlerts,
  useFleetOptions,
  useVehicle,
  useVehicleDrivers,
} from '../api/queries';
import { VehicleRentSection } from './rent';
import { VehicleTripsSection } from './trips';
import { AlertsTable, NONE, VehicleStatusBadge, fleetError, formatKm, todayIso } from './fleet-common';
import { Field, VehicleFormDialog } from './vehicle-form-dialog';
import { VehicleDocumentsSection } from './vehicle-documents';
import { ServicePlansSection, ServiceRecordsSection } from './vehicle-maintenance';
import { FuelLogsSection } from './fuel';

/** One vehicle: its file, alerts, drivers, renewals, maintenance, odometer and attachments (migration 0160). */
export function VehiclePage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { data: vehicle } = useVehicle(id);
  const { data: alerts = [] } = useFleetAlerts(id);
  const [editing, setEditing] = useState(false);
  // The tabs' server-paged lists all read the same URL params (status, q, page, dates): a new tab starts unfiltered.
  const [, setListParams] = useSearchParams();

  if (!vehicle) return null;
  return (
    <div className="grid gap-6">
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            {vehicle.plateNumber} <VehicleStatusBadge status={vehicle.status} />
          </span>
        }
        description={[vehicle.code, t(`fleet.types.${vehicle.vehicleType}`), vehicle.make, vehicle.model, vehicle.modelYear].filter(Boolean).join(' · ')}
        actions={
          <Can permission={FLEET.manage}>
            <Button variant="outline" onClick={() => setEditing(true)}>
              <Pencil />
              {t('common.edit')}
            </Button>
          </Can>
        }
      />
      <Tabs defaultValue="file" onValueChange={() => setListParams({}, { replace: true })}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="file">{t('fleet.tabs.file')}</TabsTrigger>
          <TabsTrigger value="drivers">{t('fleet.tabs.drivers')}</TabsTrigger>
          <TabsTrigger value="documents">{t('fleet.tabs.documents')}</TabsTrigger>
          <TabsTrigger value="maintenance">{t('fleet.tabs.maintenance')}</TabsTrigger>
          <TabsTrigger value="fuel">{t('fleet.tabs.fuel')}</TabsTrigger>
          {vehicle.ownership === 'rented' ? <TabsTrigger value="rent">{t('fleet.tabs.rent')}</TabsTrigger> : null}
          <TabsTrigger value="trips">{t('fleet.tabs.trips')}</TabsTrigger>
          <TabsTrigger value="odometer">{t('fleet.tabs.odometer')}</TabsTrigger>
          <TabsTrigger value="attachments">{t('fleet.tabs.attachments')}</TabsTrigger>
        </TabsList>
        <TabsContent value="file" className="grid gap-4">
          <VehicleFile vehicle={vehicle} />
          <Card>
            <CardContent className="grid gap-2 p-4">
              <h2 className="font-semibold">{t('fleet.alerts.title')}</h2>
              <AlertsTable alerts={alerts} showVehicle={false} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="drivers">
          <Card>
            <CardContent className="p-4">
              <DriversSection vehicle={vehicle} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="documents">
          <Card>
            <CardContent className="p-4">
              <VehicleDocumentsSection vehicleId={vehicle.id} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="maintenance" className="grid gap-4">
          <Card>
            <CardContent className="grid gap-2 p-4">
              <h2 className="font-semibold">{t('fleet.plans.title')}</h2>
              <ServicePlansSection vehicleId={vehicle.id} />
            </CardContent>
          </Card>
          <Card>
            <CardContent className="grid gap-2 p-4">
              <h2 className="font-semibold">{t('fleet.services.log')}</h2>
              <ServiceRecordsSection vehicleId={vehicle.id} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="fuel">
          <Card>
            <CardContent className="p-4">
              <FuelLogsSection vehicleId={vehicle.id} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="rent">
          <VehicleRentSection vehicle={vehicle} />
        </TabsContent>
        <TabsContent value="trips">
          <VehicleTripsSection vehicle={vehicle} />
        </TabsContent>
        <TabsContent value="odometer">
          <Card>
            <CardContent className="p-4">
              <OdometerSection vehicleId={vehicle.id} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="attachments">
          <AttachmentsPanel entityType="vehicle" entityId={vehicle.id} />
        </TabsContent>
      </Tabs>
      <VehicleFormDialog open={editing} vehicle={vehicle} onClose={() => setEditing(false)} />
    </div>
  );
}

function VehicleFile({ vehicle }: { vehicle: VehicleDto }) {
  const { t } = useTranslation();
  const rows: [string, React.ReactNode][] = [
    [t('fleet.fields.branch'), vehicle.branchName],
    [t('fleet.fields.driver'), vehicle.driver ? `${vehicle.driver.name} (${t('fleet.drivers.since', { date: vehicle.driver.fromDate })})` : '—'],
    [t('fleet.fields.odometer'), `${formatKm(vehicle.odometer)} ${t('fleet.km')}${vehicle.odometerDate ? ` — ${vehicle.odometerDate}` : ''}`],
    [t('fleet.fields.ownership'), t(`fleet.ownership.${vehicle.ownership}`)],
    [t('fleet.fields.fixedAsset'), vehicle.fixedAssetName ?? '—'],
    [t('fleet.fields.vanWarehouse'), vehicle.warehouseName ? `${vehicle.warehouseName}${vehicle.vanRepName ? ` — ${vehicle.vanRepName}` : ''}` : '—'],
    [t('fleet.fields.costCenter'), <Badge key="cc" variant="outline">{vehicle.costCenterCode}</Badge>],
    [t('fleet.fields.fuelType'), t(`fleet.fuels.${vehicle.fuelType}`)],
    [t('fleet.fields.tankCapacity'), vehicle.tankCapacityLiters ?? '—'],
    [t('fleet.fields.color'), vehicle.color ?? '—'],
    [t('fleet.fields.chassisNumber'), vehicle.chassisNumber ?? '—'],
    [t('fleet.fields.engineNumber'), vehicle.engineNumber ?? '—'],
    [t('fleet.fields.acquisitionDate'), vehicle.acquisitionDate ?? '—'],
    [t('fleet.fields.notes'), vehicle.notes ?? '—'],
  ];
  return (
    <Card>
      <CardContent className="grid gap-x-8 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="grid gap-0.5">
            <span className="text-xs text-muted-foreground">{label}</span>
            <span className="text-sm">{value}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function DriversSection({ vehicle }: { vehicle: VehicleDto }) {
  const { t } = useTranslation();
  const { data: drivers = [] } = useVehicleDrivers(vehicle.id);
  const [open, setOpen] = useState(false);
  return (
    <div className="grid gap-3">
      <div className="flex justify-end">
        <Can permission={FLEET.manage}>
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus />
            {t('fleet.drivers.assign')}
          </Button>
        </Can>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('fleet.drivers.name')}</TableHead>
            <TableHead>{t('fleet.drivers.from')}</TableHead>
            <TableHead>{t('fleet.drivers.to')}</TableHead>
            <TableHead>{t('fleet.fields.notes')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {drivers.length === 0 ? (
            <TableRow>
              <TableCell colSpan={4} className="py-6 text-center text-sm text-muted-foreground">
                {t('fleet.drivers.empty')}
              </TableCell>
            </TableRow>
          ) : null}
          {drivers.map((d) => (
            <TableRow key={d.id}>
              <TableCell>
                {d.driverName} {d.toDate === null ? <Badge variant="success">{t('fleet.drivers.current')}</Badge> : null}
              </TableCell>
              <TableCell>{d.fromDate}</TableCell>
              <TableCell>{d.toDate ?? '—'}</TableCell>
              <TableCell>{d.notes ?? ''}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <AssignDriverDialog vehicle={vehicle} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

function AssignDriverDialog({ vehicle, open, onClose }: { vehicle: VehicleDto; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const assign = useAssignDriver(vehicle.id);
  const { data: options } = useFleetOptions(open);
  const END = '__end__';
  const [employeeId, setEmployeeId] = useState(NONE);
  const [name, setName] = useState('');
  const [fromDate, setFromDate] = useState(todayIso());
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!open) return;
    setEmployeeId(NONE);
    setName('');
    setFromDate(todayIso());
    setNotes('');
  }, [open]);

  async function submit() {
    const ending = employeeId === END;
    try {
      await assign.mutateAsync({
        employeeId: !ending && employeeId !== NONE ? employeeId : null,
        driverName: !ending && employeeId === NONE ? name.trim() || null : null,
        fromDate,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fleet.drivers.assign')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label={t('fleet.fields.driver')}>
            <Select value={employeeId} onValueChange={setEmployeeId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t('fleet.drivers.byName')}</SelectItem>
                {vehicle.driver ? <SelectItem value={END}>{t('fleet.drivers.endOnly')}</SelectItem> : null}
                {(options?.employees ?? []).map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {employeeId === NONE ? (
            <Field label={t('fleet.drivers.name')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          ) : null}
          <Field label={employeeId === END ? t('fleet.drivers.endDate') : t('fleet.drivers.from')} hint={vehicle.driver && employeeId !== END ? t('fleet.drivers.closesCurrent', { name: vehicle.driver.name }) : undefined}>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.notes')}>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={assign.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type OdometerTab = 'all' | VehicleOdometerReadingDto['source'];
const ODOMETER_TABS: readonly OdometerTab[] = ['all', 'manual', 'service', 'fuel', 'trip'];

/**
 * A vehicle's odometer log, server-paged (gap #59 — every fill-up and trip adds a reading): tabs by source with
 * counts, reading date, search in the notes; hand-entered readings can be deleted.
 */
function OdometerSection({ vehicleId }: { vehicleId: string }) {
  const { t } = useTranslation();
  const add = useAddOdometerReading(vehicleId);
  const remove = useDeleteOdometerReading(vehicleId);
  const canRecord = useHasPermission(FLEET.servicesManage);
  const [date, setDate] = useState(todayIso());
  const [reading, setReading] = useState('');

  async function submit() {
    if (!reading) return;
    try {
      await add.mutateAsync({ readingDate: date, reading: Number(reading) });
      setReading('');
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const removeReading = remove.mutateAsync;
  const columns = useMemo<ColumnDef<VehicleOdometerReadingDto>[]>(() => {
    async function handleDelete(id: string) {
      if (!(await confirmDialog(t('fleet.odometer.deleteConfirm'), { tone: 'danger' }))) return;
      try {
        await removeReading(id);
      } catch (err) {
        fleetError(err, t('common.error'));
      }
    }
    return [
      { id: 'date', header: t('fleet.odometer.date'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.readingDate}</span> },
      { id: 'reading', header: t('fleet.odometer.reading'), cell: ({ row }) => <span className="tabular-nums">{formatKm(row.original.reading)}</span> },
      {
        id: 'source',
        header: t('fleet.odometer.source'),
        cell: ({ row }) => (
          <>
            {t(`fleet.odometer.sources.${row.original.source}`)}
            {row.original.notes ? <span className="text-muted-foreground"> — {row.original.notes}</span> : null}
          </>
        ),
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => (
          <div className="text-end">
            {canRecord && row.original.source === 'manual' ? (
              <Button variant="ghost" size="icon" onClick={() => void handleDelete(row.original.id)} aria-label={t('common.delete')}>
                <Trash2 />
              </Button>
            ) : null}
          </div>
        ),
      },
    ];
  }, [t, canRecord, removeReading]);

  return (
    <div className="grid gap-3">
      {canRecord ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t('fleet.odometer.date')}>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={t('fleet.odometer.reading')}>
            <Input type="number" value={reading} onChange={(e) => setReading(e.target.value)} />
          </Field>
          <Button onClick={submit} disabled={!reading || add.isPending}>
            {t('fleet.odometer.add')}
          </Button>
        </div>
      ) : null}
      <ServerDocumentList<VehicleOdometerReadingDto, OdometerTab>
        embedded
        title={t('fleet.tabs.odometer')}
        path={`/vehicles/${vehicleId}/odometer`}
        queryKey={['fleet', 'odometer', vehicleId]}
        tabs={ODOMETER_TABS}
        tabLabel={(tab) => (tab === 'all' ? t('fleet.fuel.tabs.all') : t(`fleet.odometer.sources.${tab}`))}
        branches={false}
        columns={columns}
        searchPlaceholder={t('fleet.odometer.search')}
        exportSpec={{
          fileName: 'odometer-log',
          header: [t('fleet.odometer.date'), t('fleet.odometer.reading'), t('fleet.odometer.source'), t('fleet.fields.notes')],
          row: (r) => [r.readingDate, r.reading, t(`fleet.odometer.sources.${r.source}`), r.notes ?? ''],
        }}
      />
    </div>
  );
}
