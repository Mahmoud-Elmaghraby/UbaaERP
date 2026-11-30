import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Plus, Truck } from 'lucide-react';
import {
  Badge,
  Button,
  Can,
  Card,
  CardContent,
  Checkbox,
  EmptyState,
  Input,
  Label,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@erp-platform/ui';

import { FLEET } from '../../../lib/permissions';
import { useFleetAlerts, useVehicles } from '../api/queries';
import { AlertsTable, VehicleStatusBadge, formatKm } from './fleet-common';
import { VehicleFormDialog } from './vehicle-form-dialog';

/** «العربيات» — the fleet's vehicles with their driver, odometer and open alerts (migration 0160). */
export function VehiclesPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [includeRetired, setIncludeRetired] = useState(false);
  const [creating, setCreating] = useState(false);
  const { data: vehicles = [], isLoading } = useVehicles({ search: search.trim() || undefined, includeRetired });
  const { data: alerts = [] } = useFleetAlerts();

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('fleet.vehicles.title')}
        description={t('fleet.vehicles.subtitle')}
        actions={
          <Can permission={FLEET.manage}>
            <Button onClick={() => setCreating(true)}>
              <Plus />
              {t('fleet.vehicles.new')}
            </Button>
          </Can>
        }
      />

      {alerts.length > 0 ? (
        <Card>
          <CardContent className="grid gap-2 p-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{t('fleet.alerts.title')}</h2>
              <Link className="text-sm text-primary hover:underline" to="/fleet/alerts">
                {t('fleet.alerts.all', { count: alerts.length })}
              </Link>
            </div>
            <AlertsTable alerts={alerts.slice(0, 5)} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className="grid gap-4 p-4">
          <div className="flex flex-wrap items-center gap-4">
            <Input className="max-w-xs" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('fleet.vehicles.search')} />
            <Label className="flex items-center gap-2 text-sm font-normal">
              <Checkbox checked={includeRetired} onCheckedChange={(c) => setIncludeRetired(c === true)} />
              {t('fleet.vehicles.includeRetired')}
            </Label>
          </div>
          {!isLoading && vehicles.length === 0 ? (
            <EmptyState icon={<Truck />} title={t('fleet.vehicles.empty')} description={t('fleet.vehicles.emptyHint')} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('fleet.fields.code')}</TableHead>
                  <TableHead>{t('fleet.fields.plateNumber')}</TableHead>
                  <TableHead>{t('fleet.fields.vehicleType')}</TableHead>
                  <TableHead>{t('fleet.fields.driver')}</TableHead>
                  <TableHead>{t('fleet.fields.branch')}</TableHead>
                  <TableHead>{t('fleet.fields.odometer')}</TableHead>
                  <TableHead>{t('fleet.fields.status')}</TableHead>
                  <TableHead>{t('fleet.alerts.title')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {vehicles.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell className="font-mono text-xs">{v.code}</TableCell>
                    <TableCell>
                      <Link className="font-medium text-primary hover:underline" to={`/fleet/vehicles/${v.id}`}>
                        {v.plateNumber}
                      </Link>
                      <div className="text-xs text-muted-foreground">{[v.make, v.model, v.modelYear].filter(Boolean).join(' ')}</div>
                    </TableCell>
                    <TableCell>
                      {t(`fleet.types.${v.vehicleType}`)}
                      {v.warehouseName ? <div className="text-xs text-muted-foreground">{t('fleet.vehicles.vanOf', { name: v.vanRepName ?? v.warehouseName })}</div> : null}
                    </TableCell>
                    <TableCell>{v.driver?.name ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{v.branchName}</TableCell>
                    <TableCell className="tabular-nums">{formatKm(v.odometer)}</TableCell>
                    <TableCell>
                      <VehicleStatusBadge status={v.status} />
                    </TableCell>
                    <TableCell>{v.alertCount > 0 ? <Badge variant="warning">{v.alertCount}</Badge> : null}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <VehicleFormDialog open={creating} vehicle={null} onClose={() => setCreating(false)} />
    </div>
  );
}

/** «تنبيهات الأسطول» — every expired / due renewal and overdue / due maintenance. */
export function FleetAlertsPage() {
  const { t } = useTranslation();
  const { data: alerts = [] } = useFleetAlerts();
  return (
    <div className="grid gap-6">
      <PageHeader title={t('fleet.alerts.title')} description={t('fleet.alerts.subtitle')} />
      <Card>
        <CardContent className="p-4">
          <AlertsTable alerts={alerts} />
        </CardContent>
      </Card>
    </div>
  );
}
