import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { PaperSizeDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { PrintRegistry } from '../../../shared/printing/print-registry';
import type { PrintDocumentBody, PrintProvider } from '../../../shared/printing/print-provider';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { ANY_FLEET_PERMISSION } from '../../../shared/auth/fleet-permissions';
import { localIsoDate } from '../../../shared/time/local-date';
import { VehicleTripsService } from '../application/vehicle-trips.service';
import { TRIP_STATUS_AR } from '../domain/trip-rules';

const RESULT_AR: Record<string, string> = { pending: '', delivered: 'اتسلّم', returned: 'رجع' };

function time(at: Date | null): string | null {
  if (!at) return null;
  const d = new Date(at);
  return `${localIsoDate(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * مانيفست الرحلة (migration 0163): the trip's header (vehicle, driver, helper, rep, route, out / in) and its delivery
 * notes in loading order with the customer, address and phone, and a column for the result. No money on it.
 */
class TripManifestPrintProvider implements PrintProvider {
  readonly documentType = 'vehicle_trip';
  readonly label = 'مانيفست الرحلة';
  readonly paperSizes: PaperSizeDto[] = ['a4'];
  readonly permissions = ANY_FLEET_PERMISSION;
  readonly feature = FEATURE_KEYS.FLEET;

  constructor(private readonly trips: VehicleTripsService) {}

  async build(db: Kysely<TenantDatabase>, id: string): Promise<PrintDocumentBody> {
    const trip = await this.trips.get(db, id);
    const fields = [
      { label: 'العربية', value: `${trip.vehiclePlate} (${trip.vehicleCode})` },
      { label: 'السواق', value: trip.driverName },
    ];
    if (trip.helperName) fields.push({ label: 'المساعد', value: trip.helperName });
    if (trip.salesRepName) fields.push({ label: 'المندوب', value: trip.salesRepName });
    if (trip.route) fields.push({ label: 'خط السير', value: trip.route });
    if (trip.purpose) fields.push({ label: 'الغرض', value: trip.purpose });
    const out = time(trip.outAt);
    if (out) fields.push({ label: 'الخروج', value: trip.odometerOut !== null ? `${out} — عداد ${trip.odometerOut}` : out });
    const back = time(trip.inAt);
    if (back) fields.push({ label: 'الرجوع', value: trip.odometerIn !== null ? `${back} — عداد ${trip.odometerIn}` : back });
    if (trip.distanceKm !== null) fields.push({ label: 'المسافة', value: `${trip.distanceKm} كم` });
    fields.push({ label: 'عدد الأذون', value: String(trip.deliveryCount) });
    return {
      id,
      title: 'مانيفست رحلة',
      number: trip.number,
      status: trip.status,
      statusLabel: trip.status === 'returned' ? null : TRIP_STATUS_AR[trip.status],
      date: trip.tripDate,
      currency: 'EGP',
      party: null,
      fields,
      lines: (trip.deliveries ?? []).map((d) => ({
        description: `${d.sequence}. ${d.customerName ?? '—'}`,
        sku: d.deliveryNumber,
        details: [d.customerAddress, d.customerPhone, d.salesOrderNumber, RESULT_AR[d.result], d.resultNote].filter(Boolean).join(' — ') || null,
      })),
      totals: null,
      notes: trip.notes,
      signatureLabels: ['أمين المخزن', 'السواق', 'المراجع'],
    };
  }
}

@Injectable()
export class FleetPrintRegistration implements OnModuleInit {
  constructor(
    private readonly registry: PrintRegistry,
    private readonly trips: VehicleTripsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(new TripManifestPrintProvider(this.trips));
  }
}
