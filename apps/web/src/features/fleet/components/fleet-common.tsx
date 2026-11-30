import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { FleetAlertDto, VehicleDocumentStatusDto, VehicleServiceDueStatusDto, VehicleStatusDto } from '@erp-platform/contracts';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, toast } from '@erp-platform/ui';

import { ApiError } from '../../../lib/api-client';

/** Light fleet (migration 0160): small shared pieces of the fleet screens. */

export const NONE = '__none__';

export function fleetError(err: unknown, fallback: string): void {
  toast.error(err instanceof ApiError ? err.message : fallback);
}

export function formatKm(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return value.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function VehicleStatusBadge({ status }: { status: VehicleStatusDto }) {
  const { t } = useTranslation();
  const variant = status === 'active' ? 'success' : status === 'in_workshop' ? 'warning' : status === 'retired' ? 'neutral' : 'danger';
  return <Badge variant={variant}>{t(`fleet.status.${status}`)}</Badge>;
}

export function DocumentStatusBadge({ status, daysLeft }: { status: VehicleDocumentStatusDto; daysLeft: number }) {
  const { t } = useTranslation();
  const variant = status === 'valid' ? 'success' : status === 'due_soon' ? 'warning' : status === 'expired' ? 'danger' : 'neutral';
  const extra = status === 'due_soon' ? ` · ${t('fleet.daysLeft', { count: daysLeft })}` : status === 'expired' ? ` · ${t('fleet.daysAgo', { count: -daysLeft })}` : '';
  return (
    <Badge variant={variant}>
      {t(`fleet.documents.status.${status}`)}
      {extra}
    </Badge>
  );
}

export function DueStatusBadge({ status }: { status: VehicleServiceDueStatusDto }) {
  const { t } = useTranslation();
  const variant = status === 'ok' ? 'success' : status === 'due_soon' ? 'warning' : status === 'overdue' ? 'danger' : 'neutral';
  return <Badge variant={variant}>{t(`fleet.plans.due.${status}`)}</Badge>;
}

/** Expired / due renewals and overdue / due maintenance, most urgent first. */
export function AlertsTable({ alerts, showVehicle = true }: { alerts: FleetAlertDto[]; showVehicle?: boolean }) {
  const { t } = useTranslation();
  if (alerts.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{t('fleet.alerts.none')}</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('fleet.alerts.kind')}</TableHead>
          {showVehicle ? <TableHead>{t('fleet.vehicle')}</TableHead> : null}
          <TableHead>{t('fleet.alerts.what')}</TableHead>
          <TableHead>{t('fleet.alerts.due')}</TableHead>
          <TableHead>{t('fleet.alerts.left')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {alerts.map((a) => {
          const danger = a.kind === 'document_expired' || a.kind === 'service_overdue';
          const left = [
            a.daysLeft !== null ? (a.daysLeft >= 0 ? t('fleet.daysLeft', { count: a.daysLeft }) : t('fleet.daysAgo', { count: -a.daysLeft })) : null,
            a.kmLeft !== null ? (a.kmLeft > 0 ? t('fleet.kmLeft', { km: formatKm(a.kmLeft) }) : t('fleet.kmOver', { km: formatKm(-a.kmLeft) })) : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <TableRow key={`${a.kind}-${a.refId}`}>
              <TableCell>
                <Badge variant={danger ? 'danger' : 'warning'}>{t(`fleet.alerts.kinds.${a.kind}`)}</Badge>
              </TableCell>
              {showVehicle ? (
                <TableCell>
                  {a.vehicleId ? (
                    <Link className="text-primary hover:underline" to={`/fleet/vehicles/${a.vehicleId}`}>
                      {a.vehiclePlate}
                    </Link>
                  ) : (
                    '—'
                  )}
                </TableCell>
              ) : null}
              <TableCell>
                {a.documentKind && a.documentKind !== 'other' ? t(`fleet.documents.kinds.${a.documentKind}`) : a.title}
                {a.holderName ? <span className="text-muted-foreground"> — {a.holderName}</span> : null}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {[a.dueDate, a.dueOdometer !== null ? `${formatKm(a.dueOdometer)} ${t('fleet.km')}` : null].filter(Boolean).join(' / ')}
              </TableCell>
              <TableCell className={danger ? 'text-destructive' : ''}>{left}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
