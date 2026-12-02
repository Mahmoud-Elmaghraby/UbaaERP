import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { fleetPaymentMethodSchema } from './fleet-cost.contract';
import { documentPageQuerySchema } from '../common/paging.contract';

/**
 * Light fleet, part 1 (migration 0160 — owner's design 2026-11-30): the vehicle file, its drivers, renewals
 * (licence / insurance / inspection / driver's licence), the odometer log, maintenance plans and the
 * maintenance log. Each vehicle has its own cost centre; it may be a fixed asset (owned) and a rep's van
 * warehouse. Behind the 'fleet' activity switch.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO date (YYYY-MM-DD)');
const nonNegativeMinor = z.string().regex(/^\d+$/, 'must be a non-negative integer string (minor units)');
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const odometerValue = z.number().min(0).max(99_999_999);

export const vehicleTypeSchema = z.enum(['van', 'pickup', 'truck', 'car', 'motorcycle', 'other']);
export type VehicleTypeDto = z.infer<typeof vehicleTypeSchema>;
export const vehicleFuelTypeSchema = z.enum(['petrol', 'diesel', 'gas', 'electric', 'other']);
export type VehicleFuelTypeDto = z.infer<typeof vehicleFuelTypeSchema>;
export const vehicleStatusSchema = z.enum(['active', 'in_workshop', 'out_of_service', 'retired']);
export type VehicleStatusDto = z.infer<typeof vehicleStatusSchema>;
export const vehicleOwnershipSchema = z.enum(['owned', 'rented']);
export type VehicleOwnershipDto = z.infer<typeof vehicleOwnershipSchema>;

export const vehicleCurrentDriverSchema = z.object({
  employeeId: z.string().uuid().nullable(),
  name: z.string(),
  fromDate: isoDate,
});

export const vehicleSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  plateNumber: z.string(),
  vehicleType: vehicleTypeSchema,
  make: z.string().nullable(),
  model: z.string().nullable(),
  modelYear: z.number().int().nullable(),
  color: z.string().nullable(),
  chassisNumber: z.string().nullable(),
  engineNumber: z.string().nullable(),
  fuelType: vehicleFuelTypeSchema,
  tankCapacityLiters: z.number().nullable(),
  branchId: z.string().uuid(),
  branchName: z.string(),
  status: vehicleStatusSchema,
  ownership: vehicleOwnershipSchema,
  fixedAssetId: z.string().uuid().nullable(),
  fixedAssetName: z.string().nullable(),
  /** The rep's van warehouse this vehicle is (migration 0158), and the rep holding it. */
  warehouseId: z.string().uuid().nullable(),
  warehouseName: z.string().nullable(),
  vanRepName: z.string().nullable(),
  costCenterId: z.string().uuid(),
  costCenterCode: z.string(),
  acquisitionDate: isoDate.nullable(),
  odometer: z.number(),
  odometerDate: isoDate.nullable(),
  driver: vehicleCurrentDriverSchema.nullable(),
  notes: z.string().nullable(),
  customFields: z.record(z.unknown()),
  /** Open alerts of this vehicle (expired / due renewals and maintenance). */
  alertCount: z.number().int(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type VehicleDto = z.infer<typeof vehicleSchema>;

const vehicleFields = {
  plateNumber: z.string().trim().min(1).max(40),
  vehicleType: vehicleTypeSchema.default('van'),
  make: optionalText(80),
  model: optionalText(80),
  modelYear: z.number().int().min(1950).max(2100).nullable().optional(),
  color: optionalText(40),
  chassisNumber: optionalText(60),
  engineNumber: optionalText(60),
  fuelType: vehicleFuelTypeSchema.default('petrol'),
  tankCapacityLiters: z.number().positive().max(10_000).nullable().optional(),
  branchId: z.string().uuid(),
  status: vehicleStatusSchema.default('active'),
  ownership: vehicleOwnershipSchema.default('owned'),
  fixedAssetId: z.string().uuid().nullable().optional(),
  warehouseId: z.string().uuid().nullable().optional(),
  acquisitionDate: isoDate.nullable().optional(),
  notes: optionalText(2000),
  customFields: z.record(z.unknown()).optional(),
};

export const createVehicleSchema = z.object({
  /** Empty = generated (VH-0001…). */
  code: z.string().trim().min(1).max(30).optional(),
  ...vehicleFields,
  /** The reading when the vehicle enters the file (the odometer log's first row). */
  odometer: odometerValue.optional(),
  /** The first driver (optional). */
  driverEmployeeId: z.string().uuid().nullable().optional(),
  driverName: optionalText(120),
});
export type CreateVehicleDto = z.infer<typeof createVehicleSchema>;

export const updateVehicleSchema = z
  .object({
    plateNumber: vehicleFields.plateNumber,
    vehicleType: vehicleTypeSchema,
    make: vehicleFields.make,
    model: vehicleFields.model,
    modelYear: vehicleFields.modelYear,
    color: vehicleFields.color,
    chassisNumber: vehicleFields.chassisNumber,
    engineNumber: vehicleFields.engineNumber,
    fuelType: vehicleFuelTypeSchema,
    tankCapacityLiters: vehicleFields.tankCapacityLiters,
    branchId: z.string().uuid(),
    status: vehicleStatusSchema,
    ownership: vehicleOwnershipSchema,
    fixedAssetId: vehicleFields.fixedAssetId,
    warehouseId: vehicleFields.warehouseId,
    acquisitionDate: vehicleFields.acquisitionDate,
    notes: vehicleFields.notes,
    customFields: vehicleFields.customFields,
  })
  .partial();
export type UpdateVehicleDto = z.infer<typeof updateVehicleSchema>;

export const vehicleListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  branchId: z.string().uuid().optional(),
  status: vehicleStatusSchema.optional(),
  /** Default: everything but retired vehicles. */
  includeRetired: z.coerce.boolean().optional(),
});
export type VehicleListQueryDto = z.infer<typeof vehicleListQuerySchema>;

// ── drivers ──────────────────────────────────────────────────────────────────

export const vehicleDriverSchema = z.object({
  id: z.string().uuid(),
  vehicleId: z.string().uuid(),
  employeeId: z.string().uuid().nullable(),
  driverName: z.string(),
  fromDate: isoDate,
  toDate: isoDate.nullable(),
  notes: z.string().nullable(),
});
export type VehicleDriverDto = z.infer<typeof vehicleDriverSchema>;

/**
 * Hand the vehicle to a driver from a date (the current one is closed the day before), or — with neither
 * an employee nor a name — just end the current assignment on `fromDate`.
 */
export const assignVehicleDriverSchema = z.object({
  employeeId: z.string().uuid().nullable().optional(),
  driverName: optionalText(120),
  fromDate: isoDate,
  notes: optionalText(500),
});
export type AssignVehicleDriverDto = z.infer<typeof assignVehicleDriverSchema>;

// ── renewals ─────────────────────────────────────────────────────────────────

export const vehicleDocumentKindSchema = z.enum(['traffic_licence', 'insurance', 'inspection', 'driver_licence', 'other']);
export type VehicleDocumentKindDto = z.infer<typeof vehicleDocumentKindSchema>;
/** valid → due_soon (inside its remind-before days) → expired; renewed = superseded by a newer row. */
export const vehicleDocumentStatusSchema = z.enum(['valid', 'due_soon', 'expired', 'renewed']);
export type VehicleDocumentStatusDto = z.infer<typeof vehicleDocumentStatusSchema>;

export const vehicleDocumentSchema = z.object({
  id: z.string().uuid(),
  vehicleId: z.string().uuid().nullable(),
  vehiclePlate: z.string().nullable(),
  employeeId: z.string().uuid().nullable(),
  /** The employee's name, else the free-text holder. */
  holderName: z.string().nullable(),
  kind: vehicleDocumentKindSchema,
  title: z.string().nullable(),
  documentNumber: z.string().nullable(),
  issuer: z.string().nullable(),
  startDate: isoDate.nullable(),
  expiryDate: isoDate,
  remindDays: z.number().int(),
  notes: z.string().nullable(),
  renewedById: z.string().uuid().nullable(),
  status: vehicleDocumentStatusSchema,
  /** Days to expiry (negative once expired). */
  daysLeft: z.number().int(),
  createdAt: z.coerce.date(),
  /** Migration 0161: what the renewal cost and how it was paid (cost null = none entered). */
  cost: moneySchema.nullable(),
  paymentMethod: fleetPaymentMethodSchema,
  treasuryId: z.string().uuid().nullable(),
  treasuryName: z.string().nullable(),
  supplierId: z.string().uuid().nullable(),
  supplierName: z.string().nullable(),
  paidDate: isoDate.nullable(),
  /** Set once the payment was voided (its mirror entry posted); the row itself stays. */
  paymentVoidedAt: z.coerce.date().nullable(),
  paymentVoidReason: z.string().nullable(),
});
export type VehicleDocumentDto = z.infer<typeof vehicleDocumentSchema>;

const documentFields = {
  title: optionalText(120),
  documentNumber: optionalText(80),
  issuer: optionalText(120),
  startDate: isoDate.nullable().optional(),
  expiryDate: isoDate,
  remindDays: z.number().int().min(0).max(365).default(30),
  notes: optionalText(1000),
};

/**
 * Migration 0161: the renewal's cost and how it was paid — entered with the row (create / renew) and then locked;
 * a mistake is corrected by voiding the payment. 'treasury' / 'supplier' need a cost.
 */
const documentPaymentFields = {
  costMinorUnits: nonNegativeMinor.default('0'),
  paymentMethod: fleetPaymentMethodSchema.default('none'),
  treasuryId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  /** Default: the start date, else today. */
  paidDate: isoDate.nullable().optional(),
};

export const createVehicleDocumentSchema = z.object({
  vehicleId: z.string().uuid().nullable().optional(),
  employeeId: z.string().uuid().nullable().optional(),
  holderName: optionalText(120),
  kind: vehicleDocumentKindSchema,
  ...documentFields,
  ...documentPaymentFields,
});
export type CreateVehicleDocumentDto = z.infer<typeof createVehicleDocumentSchema>;

export const updateVehicleDocumentSchema = z
  .object({ ...documentFields, remindDays: z.number().int().min(0).max(365) })
  .partial();
export type UpdateVehicleDocumentDto = z.infer<typeof updateVehicleDocumentSchema>;

/** Renewing: a new row for the same vehicle / holder / kind, the old one is marked renewed. */
export const renewVehicleDocumentSchema = z.object({ ...documentFields, ...documentPaymentFields });
export type RenewVehicleDocumentDto = z.infer<typeof renewVehicleDocumentSchema>;

/**
 * With `limit` / `offset`: one page (gap #59), soonest expiry first — tab (`status` valid / due_soon / expired /
 * renewed, or `current` = every row not renewed), vehicle, kind, expiry date (`fromDate` / `toDate`), search by
 * number / plate / holder / issuer. Without: the plain list.
 */
export const vehicleDocumentQuerySchema = documentPageQuerySchema.extend({
  vehicleId: z.string().uuid().optional(),
  kind: vehicleDocumentKindSchema.optional(),
  /** Default: current rows only (not renewed). */
  includeRenewed: z.coerce.boolean().optional(),
  /** Paged: only the current rows (the «سارية» tab). */
  current: z.coerce.boolean().optional(),
});
export type VehicleDocumentQueryDto = z.infer<typeof vehicleDocumentQuerySchema>;

// ── odometer ─────────────────────────────────────────────────────────────────

export const vehicleOdometerSourceSchema = z.enum(['manual', 'service', 'fuel', 'trip']);
export const vehicleOdometerReadingSchema = z.object({
  id: z.string().uuid(),
  vehicleId: z.string().uuid(),
  readingDate: isoDate,
  reading: z.number(),
  source: vehicleOdometerSourceSchema,
  sourceId: z.string().uuid().nullable(),
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type VehicleOdometerReadingDto = z.infer<typeof vehicleOdometerReadingSchema>;

export const createVehicleOdometerReadingSchema = z.object({
  readingDate: isoDate,
  reading: odometerValue,
  notes: optionalText(500),
});
export type CreateVehicleOdometerReadingDto = z.infer<typeof createVehicleOdometerReadingSchema>;

/**
 * A vehicle's odometer log. With `limit` / `offset`: one page (gap #59), newest first — tab (`status` = the source:
 * manual / service / fuel / trip), reading date (`fromDate` / `toDate`), search in the notes. Without: every reading.
 */
export const vehicleOdometerQuerySchema = documentPageQuerySchema;
export type VehicleOdometerQueryDto = z.infer<typeof vehicleOdometerQuerySchema>;

// ── maintenance types and plans ──────────────────────────────────────────────

export const vehicleServiceTypeSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  intervalKm: z.number().int().nullable(),
  intervalMonths: z.number().int().nullable(),
  isActive: z.boolean(),
});
export type VehicleServiceTypeDto = z.infer<typeof vehicleServiceTypeSchema>;

export const createVehicleServiceTypeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  intervalKm: z.number().int().positive().max(1_000_000).nullable().optional(),
  intervalMonths: z.number().int().min(1).max(120).nullable().optional(),
});
export type CreateVehicleServiceTypeDto = z.infer<typeof createVehicleServiceTypeSchema>;
export const updateVehicleServiceTypeSchema = createVehicleServiceTypeSchema.extend({ isActive: z.boolean() }).partial();
export type UpdateVehicleServiceTypeDto = z.infer<typeof updateVehicleServiceTypeSchema>;

/** ok → due_soon (inside the remind-before km / days) → overdue; unknown = no baseline to count from. */
export const vehicleServiceDueStatusSchema = z.enum(['ok', 'due_soon', 'overdue', 'unknown']);
export type VehicleServiceDueStatusDto = z.infer<typeof vehicleServiceDueStatusSchema>;

export const vehicleServicePlanSchema = z.object({
  id: z.string().uuid(),
  vehicleId: z.string().uuid(),
  vehiclePlate: z.string(),
  serviceTypeId: z.string().uuid(),
  serviceTypeName: z.string(),
  intervalKm: z.number().int().nullable(),
  intervalMonths: z.number().int().nullable(),
  remindKm: z.number().int(),
  remindDays: z.number().int(),
  baselineDate: isoDate.nullable(),
  baselineOdometer: z.number().nullable(),
  isActive: z.boolean(),
  /** The last maintenance record that included this type, else the plan's baseline. */
  lastDate: isoDate.nullable(),
  lastOdometer: z.number().nullable(),
  lastServiceNumber: z.string().nullable(),
  nextDueDate: isoDate.nullable(),
  nextDueOdometer: z.number().nullable(),
  daysLeft: z.number().int().nullable(),
  kmLeft: z.number().nullable(),
  dueStatus: vehicleServiceDueStatusSchema,
});
export type VehicleServicePlanDto = z.infer<typeof vehicleServicePlanSchema>;

const planFields = {
  intervalKm: z.number().int().positive().max(1_000_000).nullable().optional(),
  intervalMonths: z.number().int().min(1).max(120).nullable().optional(),
  remindKm: z.number().int().min(0).max(100_000).optional(),
  remindDays: z.number().int().min(0).max(365).optional(),
  baselineDate: isoDate.nullable().optional(),
  baselineOdometer: odometerValue.nullable().optional(),
};
/** Interval km / months left out = the service type's default. */
export const createVehicleServicePlanSchema = z.object({ serviceTypeId: z.string().uuid(), ...planFields });
export type CreateVehicleServicePlanDto = z.infer<typeof createVehicleServicePlanSchema>;
export const updateVehicleServicePlanSchema = z.object({ ...planFields, isActive: z.boolean().optional() });
export type UpdateVehicleServicePlanDto = z.infer<typeof updateVehicleServicePlanSchema>;

// ── maintenance log (MS-) ────────────────────────────────────────────────────

export const vehicleServiceItemSchema = z.object({
  id: z.string().uuid(),
  serviceTypeId: z.string().uuid().nullable(),
  serviceTypeName: z.string().nullable(),
  description: z.string().nullable(),
  amount: moneySchema,
});
export type VehicleServiceItemDto = z.infer<typeof vehicleServiceItemSchema>;

export const vehicleServiceRecordSchema = z.object({
  id: z.string().uuid(),
  number: z.string(),
  vehicleId: z.string().uuid(),
  vehiclePlate: z.string(),
  branchId: z.string().uuid().nullable(),
  serviceDate: isoDate,
  odometer: z.number().nullable(),
  vendorName: z.string().nullable(),
  supplierId: z.string().uuid().nullable(),
  supplierName: z.string().nullable(),
  total: moneySchema,
  status: z.enum(['done', 'voided']),
  notes: z.string().nullable(),
  items: z.array(vehicleServiceItemSchema),
  createdAt: z.coerce.date(),
  voidReason: z.string().nullable(),
  voidedAt: z.coerce.date().nullable(),
  /** Migration 0161: how it was paid — 'supplier' = on the account of the record's supplier. */
  paymentMethod: fleetPaymentMethodSchema,
  treasuryId: z.string().uuid().nullable(),
  treasuryName: z.string().nullable(),
  voidDate: isoDate.nullable(),
});
export type VehicleServiceRecordDto = z.infer<typeof vehicleServiceRecordSchema>;

export const createVehicleServiceRecordSchema = z.object({
  vehicleId: z.string().uuid(),
  serviceDate: isoDate,
  odometer: odometerValue.nullable().optional(),
  vendorName: optionalText(120),
  supplierId: z.string().uuid().nullable().optional(),
  notes: optionalText(2000),
  /** Migration 0161: 'treasury' needs treasuryId, 'supplier' needs supplierId (and a total above zero). */
  paymentMethod: fleetPaymentMethodSchema.default('none'),
  treasuryId: z.string().uuid().nullable().optional(),
  items: z
    .array(
      z
        .object({
          serviceTypeId: z.string().uuid().nullable().optional(),
          description: optionalText(300),
          amountMinorUnits: nonNegativeMinor.default('0'),
        })
        .refine((item) => !!item.serviceTypeId || !!item.description, { message: 'a service type or a description is required' }),
    )
    .min(1)
    .max(50),
});
export type CreateVehicleServiceRecordDto = z.infer<typeof createVehicleServiceRecordSchema>;

export const voidVehicleServiceRecordSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  /** Migration 0161: the date of a paid record's mirror entry (default today). */
  date: isoDate.optional(),
});
export type VoidVehicleServiceRecordDto = z.infer<typeof voidVehicleServiceRecordSchema>;

/**
 * With `limit` / `offset`: one page (gap #59) — tab (`status` done / voided), vehicle, supplier, service date
 * (`fromDate` / `toDate`), branch, search by number / plate / vendor; totals of the records' cost (voided count 0).
 * Without: the plain list.
 */
export const vehicleServiceRecordQuerySchema = documentPageQuerySchema.extend({
  vehicleId: z.string().uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  includeVoided: z.coerce.boolean().optional(),
});
export type VehicleServiceRecordQueryDto = z.infer<typeof vehicleServiceRecordQuerySchema>;

// ── alerts and form options ──────────────────────────────────────────────────

export const fleetAlertKindSchema = z.enum(['document_expired', 'document_due', 'service_overdue', 'service_due']);
export type FleetAlertKindDto = z.infer<typeof fleetAlertKindSchema>;

export const fleetAlertSchema = z.object({
  kind: fleetAlertKindSchema,
  vehicleId: z.string().uuid().nullable(),
  vehiclePlate: z.string().nullable(),
  /** The renewal row or the maintenance plan. */
  refId: z.string().uuid(),
  /** A document's kind / title, or the service type. */
  documentKind: vehicleDocumentKindSchema.nullable(),
  title: z.string(),
  holderName: z.string().nullable(),
  dueDate: isoDate.nullable(),
  dueOdometer: z.number().nullable(),
  daysLeft: z.number().int().nullable(),
  kmLeft: z.number().nullable(),
});
export type FleetAlertDto = z.infer<typeof fleetAlertSchema>;

export const fleetOptionsSchema = z.object({
  /** Active employees — possible drivers (read here so fleet works without the HR permission). */
  employees: z.array(z.object({ id: z.string().uuid(), code: z.string(), name: z.string() })),
  /** Van warehouses (migration 0158) not yet linked to another vehicle. */
  vanWarehouses: z.array(z.object({ id: z.string().uuid(), name: z.string(), repName: z.string().nullable(), vehicleId: z.string().uuid().nullable() })),
  /** Fixed assets not yet linked to another vehicle. */
  fixedAssets: z.array(z.object({ id: z.string().uuid(), code: z.string(), name: z.string(), vehicleId: z.string().uuid().nullable() })),
});
export type FleetOptionsDto = z.infer<typeof fleetOptionsSchema>;
