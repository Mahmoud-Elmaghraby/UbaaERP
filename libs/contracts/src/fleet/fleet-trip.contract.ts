import { z } from 'zod';
import { documentPageQuerySchema } from '../common/paging.contract';

/**
 * Light fleet, part 3b (migration 0163 — owner's design 2026-11-30): vehicle trips (TR-). A movement log — vehicle,
 * driver, helper, optional rep, time and odometer out / in, route or area, purpose — with optional delivery notes
 * (when deliveries are on), a printable manifest, and each delivery marked delivered / returned. No cash on the trip.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO date (YYYY-MM-DD)');
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const odometerValue = z.number().min(0).max(99_999_999);

export const vehicleTripStatusSchema = z.enum(['planned', 'out', 'returned', 'cancelled']);
export type VehicleTripStatusDto = z.infer<typeof vehicleTripStatusSchema>;

export const tripDeliveryResultSchema = z.enum(['pending', 'delivered', 'returned']);
export type TripDeliveryResultDto = z.infer<typeof tripDeliveryResultSchema>;

export const tripDeliverySchema = z.object({
  id: z.string().uuid(),
  deliveryId: z.string().uuid(),
  deliveryNumber: z.string(),
  deliveryDate: isoDate.nullable(),
  salesOrderNumber: z.string().nullable(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  customerAddress: z.string().nullable(),
  warehouseName: z.string().nullable(),
  sequence: z.number().int(),
  result: tripDeliveryResultSchema,
  resultNote: z.string().nullable(),
  markedAt: z.coerce.date().nullable(),
});
export type TripDeliveryDto = z.infer<typeof tripDeliverySchema>;

export const vehicleTripSchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  vehicleId: z.string().uuid(),
  vehicleCode: z.string(),
  vehiclePlate: z.string(),
  branchId: z.string().uuid(),
  tripDate: isoDate,
  driverEmployeeId: z.string().uuid().nullable(),
  driverName: z.string(),
  helperEmployeeId: z.string().uuid().nullable(),
  helperName: z.string().nullable(),
  salesRepId: z.string().uuid().nullable(),
  salesRepName: z.string().nullable(),
  route: z.string().nullable(),
  purpose: z.string().nullable(),
  status: vehicleTripStatusSchema,
  outAt: z.coerce.date().nullable(),
  odometerOut: z.number().nullable(),
  inAt: z.coerce.date().nullable(),
  odometerIn: z.number().nullable(),
  /** odometerIn − odometerOut when both are known. */
  distanceKm: z.number().nullable(),
  cancelReason: z.string().nullable(),
  notes: z.string().nullable(),
  deliveryCount: z.number().int(),
  deliveredCount: z.number().int(),
  returnedCount: z.number().int(),
  createdAt: z.coerce.date(),
  /** Only on a single trip. */
  deliveries: z.array(tripDeliverySchema).optional(),
});
export type VehicleTripDto = z.infer<typeof vehicleTripSchema>;

const tripPeople = {
  /** An employee (HR), else just a name; omitted on create = the vehicle's current driver. */
  driverEmployeeId: z.string().uuid().nullable().optional(),
  driverName: optionalText(200),
  helperEmployeeId: z.string().uuid().nullable().optional(),
  helperName: optionalText(200),
  /** Omitted on create = the rep whose van this vehicle is (if any). */
  salesRepId: z.string().uuid().nullable().optional(),
  route: optionalText(300),
  purpose: optionalText(300),
  notes: optionalText(2000),
};

export const createVehicleTripSchema = z.object({
  vehicleId: z.string().uuid(),
  tripDate: isoDate,
  ...tripPeople,
  /** Confirmed delivery notes to load, in this order (needs deliveries on). */
  deliveryIds: z.array(z.string().uuid()).max(200).optional(),
});
export type CreateVehicleTripDto = z.infer<typeof createVehicleTripSchema>;

/** Planned trips only, except the notes (any trip not cancelled). */
export const updateVehicleTripSchema = z.object({ tripDate: isoDate.optional(), ...tripPeople });
export type UpdateVehicleTripDto = z.infer<typeof updateVehicleTripSchema>;

export const tripOutSchema = z.object({
  /** Default: now. */
  outAt: z.coerce.date().optional(),
  odometerOut: odometerValue.nullable().optional(),
});
export type TripOutDto = z.infer<typeof tripOutSchema>;

export const markTripDeliverySchema = z.object({
  result: tripDeliveryResultSchema,
  note: optionalText(500),
});
export type MarkTripDeliveryDto = z.infer<typeof markTripDeliverySchema>;

export const tripReturnSchema = z.object({
  /** Default: now. */
  inAt: z.coerce.date().optional(),
  odometerIn: odometerValue.nullable().optional(),
  /** Marks given with the return (every delivery must end delivered or returned). */
  results: z.array(markTripDeliverySchema.extend({ deliveryId: z.string().uuid() })).max(200).optional(),
  notes: optionalText(2000),
});
export type TripReturnDto = z.infer<typeof tripReturnSchema>;

export const tripDeliveriesSchema = z.object({ deliveryIds: z.array(z.string().uuid()).min(1).max(200) });
export type TripDeliveriesDto = z.infer<typeof tripDeliveriesSchema>;

export const cancelTripSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type CancelTripDto = z.infer<typeof cancelTripSchema>;

/**
 * With `limit` / `offset`: one page of the filtered list (gap #59) — status tab, vehicle, driver, trip date
 * (`fromDate` / `toDate`), branch, search by number / plate / driver / route / rep. Without: the plain list.
 */
export const vehicleTripQuerySchema = documentPageQuerySchema.extend({
  vehicleId: z.string().uuid().optional(),
  status: vehicleTripStatusSchema.optional(),
  driverEmployeeId: z.string().uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type VehicleTripQueryDto = z.infer<typeof vehicleTripQuerySchema>;

/** Confirmed delivery notes of the vehicle's branch that can still be loaded on a trip. */
export const tripDeliveryCandidateQuerySchema = z.object({
  vehicleId: z.string().uuid(),
  search: z.string().trim().max(100).optional(),
});
export type TripDeliveryCandidateQueryDto = z.infer<typeof tripDeliveryCandidateQuerySchema>;

export const tripDeliveryCandidateSchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  deliveryDate: isoDate.nullable(),
  salesOrderNumber: z.string().nullable(),
  customerName: z.string().nullable(),
  warehouseName: z.string().nullable(),
});
export type TripDeliveryCandidateDto = z.infer<typeof tripDeliveryCandidateSchema>;
