import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { documentPageQuerySchema } from '../common/paging.contract';

/**
 * Light fleet, part 2 (migration 0161 — owner's design 2026-11-30): the money side. The fuel log (FL-) paid
 * from a treasury (default: the driver's custody) or on account at a station, the station's bill (SB-) that
 * groups its on-account fill-ups, and the fleet settings (which treasury expense item each cost uses).
 * Maintenance and renewal payments extend their own schemas in vehicle.contract.ts.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO date (YYYY-MM-DD)');
const positiveMinor = z.string().regex(/^[1-9]\d*$/, 'must be a positive integer string (minor units)');
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

/** How a maintenance record / renewal was paid: not through Ubaa, from a treasury, or on a supplier's account. */
export const fleetPaymentMethodSchema = z.enum(['none', 'treasury', 'supplier']);
export type FleetPaymentMethodDto = z.infer<typeof fleetPaymentMethodSchema>;

/** A fill-up: paid from a treasury (posted at once) or on account at a station (posted by the station's bill). */
export const fuelPaymentMethodSchema = z.enum(['treasury', 'account']);
export type FuelPaymentMethodDto = z.infer<typeof fuelPaymentMethodSchema>;

// ── settings ─────────────────────────────────────────────────────────────────

export const fleetSettingsSchema = z.object({
  fuelCategoryId: z.string().uuid().nullable(),
  fuelCategoryName: z.string().nullable(),
  maintenanceCategoryId: z.string().uuid().nullable(),
  maintenanceCategoryName: z.string().nullable(),
  licenceCategoryId: z.string().uuid().nullable(),
  licenceCategoryName: z.string().nullable(),
  /** Migration 0162: the item a rented vehicle's monthly rent uses. */
  rentCategoryId: z.string().uuid().nullable(),
  rentCategoryName: z.string().nullable(),
});
export type FleetSettingsDto = z.infer<typeof fleetSettingsSchema>;

export const updateFleetSettingsSchema = z
  .object({
    fuelCategoryId: z.string().uuid(),
    maintenanceCategoryId: z.string().uuid(),
    licenceCategoryId: z.string().uuid(),
    rentCategoryId: z.string().uuid(),
  })
  .partial();
export type UpdateFleetSettingsDto = z.infer<typeof updateFleetSettingsSchema>;

// ── fuel log (FL-) ───────────────────────────────────────────────────────────

export const vehicleFuelLogSchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  vehicleId: z.string().uuid(),
  vehiclePlate: z.string(),
  branchId: z.string().uuid(),
  fuelDate: isoDate,
  liters: z.number(),
  amount: moneySchema,
  odometer: z.number().nullable(),
  stationName: z.string().nullable(),
  driverEmployeeId: z.string().uuid().nullable(),
  driverName: z.string().nullable(),
  paymentMethod: fuelPaymentMethodSchema,
  treasuryId: z.string().uuid().nullable(),
  treasuryName: z.string().nullable(),
  /** The station (a supplier) of an on-account fill-up. */
  supplierId: z.string().uuid().nullable(),
  supplierName: z.string().nullable(),
  stationBillId: z.string().uuid().nullable(),
  stationBillNumber: z.string().nullable(),
  status: z.enum(['posted', 'voided']),
  notes: z.string().nullable(),
  /** Km since the vehicle's previous fill-up with an odometer, and km per litre over it (null when unknown). */
  distanceKm: z.number().nullable(),
  kmPerLiter: z.number().nullable(),
  createdAt: z.coerce.date(),
  voidDate: isoDate.nullable(),
  voidReason: z.string().nullable(),
});
export type VehicleFuelLogDto = z.infer<typeof vehicleFuelLogSchema>;

export const createVehicleFuelLogSchema = z
  .object({
    vehicleId: z.string().uuid(),
    fuelDate: isoDate,
    liters: z.number().positive().max(100_000),
    amountMinorUnits: positiveMinor,
    odometer: z.number().min(0).max(99_999_999).nullable().optional(),
    stationName: optionalText(120),
    paymentMethod: fuelPaymentMethodSchema.default('treasury'),
    treasuryId: z.string().uuid().nullable().optional(),
    supplierId: z.string().uuid().nullable().optional(),
    /** Default: the vehicle's current driver. */
    driverEmployeeId: z.string().uuid().nullable().optional(),
    driverName: optionalText(120),
    notes: optionalText(1000),
  })
  .refine((v) => (v.paymentMethod === 'treasury' ? !!v.treasuryId : !!v.supplierId), {
    message: 'a treasury (paid now) or a station supplier (on account) is required',
    path: ['paymentMethod'],
  });
export type CreateVehicleFuelLogDto = z.infer<typeof createVehicleFuelLogSchema>;

/** Voiding a fleet money document: a reason, and the date of the mirror entry (default today). */
export const voidFleetCostSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  date: isoDate.optional(),
});
export type VoidFleetCostDto = z.infer<typeof voidFleetCostSchema>;

/**
 * With `limit` / `offset`: one page of the filtered list (gap #59) — tab (`status` posted / voided, or `unbilled`),
 * vehicle, station (`supplierId`), fill-up date (`fromDate` / `toDate`), branch, search by number / plate / station /
 * driver; totals of the posted fill-ups. Without: the plain list (a station bill's unbilled fill-ups).
 */
export const vehicleFuelLogQuerySchema = documentPageQuerySchema.extend({
  vehicleId: z.string().uuid().optional(),
  supplierId: z.string().uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  /** Only on-account fill-ups not on a station bill yet. */
  unbilled: z.coerce.boolean().optional(),
  includeVoided: z.coerce.boolean().optional(),
});
export type VehicleFuelLogQueryDto = z.infer<typeof vehicleFuelLogQuerySchema>;

/** What the fuel form pre-fills for a vehicle: its current driver and that driver's custody. */
export const vehicleFuelDefaultsSchema = z.object({
  vehicleId: z.string().uuid(),
  odometer: z.number(),
  driverEmployeeId: z.string().uuid().nullable(),
  driverName: z.string().nullable(),
  treasuryId: z.string().uuid().nullable(),
  treasuryName: z.string().nullable(),
});
export type VehicleFuelDefaultsDto = z.infer<typeof vehicleFuelDefaultsSchema>;

/** Consumption per vehicle over a period. */
export const vehicleFuelSummarySchema = z.object({
  vehicleId: z.string().uuid(),
  vehiclePlate: z.string(),
  fillUps: z.number().int(),
  liters: z.number(),
  amount: moneySchema,
  distanceKm: z.number().nullable(),
  kmPerLiter: z.number().nullable(),
  /** Fuel cost per km, minor units (rounded). */
  costPerKmMinorUnits: z.string().nullable(),
});
export type VehicleFuelSummaryDto = z.infer<typeof vehicleFuelSummarySchema>;

export const vehicleFuelSummaryQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  vehicleId: z.string().uuid().optional(),
});
export type VehicleFuelSummaryQueryDto = z.infer<typeof vehicleFuelSummaryQuerySchema>;

// ── station bill (SB-) ───────────────────────────────────────────────────────

export const fleetStationBillSchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  supplierId: z.string().uuid(),
  supplierName: z.string(),
  branchId: z.string().uuid(),
  billDate: isoDate,
  periodFrom: isoDate,
  periodTo: isoDate,
  /** The station's own invoice number. */
  supplierInvoiceNumber: z.string().nullable(),
  total: moneySchema,
  fillUpCount: z.number().int(),
  status: z.enum(['posted', 'voided']),
  notes: z.string().nullable(),
  /** Detail only (empty in the list). */
  fillUps: z.array(vehicleFuelLogSchema),
  createdAt: z.coerce.date(),
  voidDate: isoDate.nullable(),
  voidReason: z.string().nullable(),
});
export type FleetStationBillDto = z.infer<typeof fleetStationBillSchema>;

export const createFleetStationBillSchema = z
  .object({
    supplierId: z.string().uuid(),
    billDate: isoDate,
    periodFrom: isoDate,
    periodTo: isoDate,
    supplierInvoiceNumber: optionalText(80),
    fuelLogIds: z.array(z.string().uuid()).min(1).max(2000),
    /** The total printed on the station's invoice: when given, it must equal the selected fill-ups. */
    stationTotalMinorUnits: positiveMinor.nullable().optional(),
    notes: optionalText(1000),
  })
  .refine((v) => v.periodTo >= v.periodFrom, { message: 'the period ends before it starts', path: ['periodTo'] });
export type CreateFleetStationBillDto = z.infer<typeof createFleetStationBillSchema>;

/**
 * With `limit` / `offset`: one page (gap #59) — tab (`status` posted / voided), station (`supplierId`), bill date
 * (`fromDate` / `toDate`), branch, search by number / station / the station's invoice number; totals of the posted
 * bills. Without: the plain list (posted only unless `includeVoided`).
 */
export const fleetStationBillQuerySchema = documentPageQuerySchema.extend({
  supplierId: z.string().uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  includeVoided: z.coerce.boolean().optional(),
});
export type FleetStationBillQueryDto = z.infer<typeof fleetStationBillQuerySchema>;
