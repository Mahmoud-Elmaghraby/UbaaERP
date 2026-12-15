import { z } from 'zod';
import { updateOf } from '../common/update-schema';
import { moneySchema } from '../inventory/money.contract';
import { documentPageQuerySchema } from '../common/paging.contract';

/**
 * Light fleet, part 3a (migration 0162 — owner's design 2026-11-30): a rented vehicle's rent contract (VR-), the
 * monthly rent charges it makes (RT-, a draft for review unless the contract auto-posts), and the cost per vehicle
 * report (the ledger by each vehicle's cost centre, per km).
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO date (YYYY-MM-DD)');
const positiveMinor = z.string().regex(/^[1-9]\d*$/, 'must be a positive integer string (minor units)');
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const rentContractStatusSchema = z.enum(['active', 'paused', 'ended']);
export type RentContractStatusDto = z.infer<typeof rentContractStatusSchema>;

export const rentContractEventKindSchema = z.enum(['created', 'amount_changed', 'paused', 'resumed', 'ended', 'auto_post_on', 'auto_post_off']);
export type RentContractEventKindDto = z.infer<typeof rentContractEventKindSchema>;

export const rentChargeStatusSchema = z.enum(['draft', 'posted', 'voided', 'skipped']);
export type RentChargeStatusDto = z.infer<typeof rentChargeStatusSchema>;

// ── contract (VR-) ──────────────────────────────────────────────────────────

export const rentContractEventSchema = z.object({
  id: z.guid(),
  kind: rentContractEventKindSchema,
  effectiveDate: isoDate,
  amountMinorUnits: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type RentContractEventDto = z.infer<typeof rentContractEventSchema>;

export const rentChargeSchema = z.object({
  id: z.guid(),
  number: z.string(),
  contractId: z.guid(),
  contractNumber: z.string(),
  vehicleId: z.guid(),
  vehiclePlate: z.string(),
  branchId: z.guid(),
  supplierId: z.guid(),
  supplierName: z.string(),
  dueDate: isoDate,
  amount: moneySchema,
  status: rentChargeStatusSchema,
  notes: z.string().nullable(),
  postedAt: z.coerce.date().nullable(),
  voidDate: isoDate.nullable(),
  voidReason: z.string().nullable(),
  /** W8 (migration 0165): the voided / skipped month this one was made again for, and the one made again for this. */
  replacesNumber: z.string().nullable(),
  replacedByNumber: z.string().nullable(),
});
export type RentChargeDto = z.infer<typeof rentChargeSchema>;

export const rentContractSchema = z.object({
  id: z.guid(),
  number: z.string(),
  vehicleId: z.guid(),
  vehiclePlate: z.string(),
  supplierId: z.guid(),
  supplierName: z.string(),
  branchId: z.guid(),
  startDate: isoDate,
  endDate: isoDate.nullable(),
  monthlyAmount: moneySchema,
  autoPost: z.boolean(),
  status: rentContractStatusSchema,
  returnDate: isoDate.nullable(),
  lessorReference: z.string().nullable(),
  categoryId: z.guid().nullable(),
  categoryName: z.string().nullable(),
  notes: z.string().nullable(),
  /** The next month's due date while the contract is running (null when paused / ended / past its end). */
  nextDueDate: isoDate.nullable(),
  createdAt: z.coerce.date(),
  /** Only on a single contract. */
  events: z.array(rentContractEventSchema).optional(),
  charges: z.array(rentChargeSchema).optional(),
});
export type RentContractDto = z.infer<typeof rentContractSchema>;

export const createRentContractSchema = z.object({
  vehicleId: z.guid(),
  supplierId: z.guid(),
  startDate: isoDate,
  endDate: isoDate.nullable().optional(),
  monthlyAmountMinorUnits: positiveMinor,
  autoPost: z.boolean().optional(),
  lessorReference: optionalText(120),
  categoryId: z.guid().nullable().optional(),
  notes: optionalText(1000),
});
export type CreateRentContractDto = z.infer<typeof createRentContractSchema>;

/** What may change without touching the schedule. */
export const updateRentContractSchema = updateOf(z
  .object({
    endDate: isoDate.nullable(),
    lessorReference: optionalText(120),
    notes: optionalText(1000),
  })
  .partial());
export type UpdateRentContractDto = z.infer<typeof updateRentContractSchema>;

/**
 * A change from a given date: a new amount (from the month due on / after the date), a pause, a resume, the vehicle's
 * return (ends the contract) or switching auto-post. Months already posted on / after the date must be voided first.
 */
export const rentContractChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('amount_changed'), effectiveDate: isoDate, amountMinorUnits: positiveMinor, notes: optionalText(500) }),
  z.object({ kind: z.literal('paused'), effectiveDate: isoDate, notes: optionalText(500) }),
  z.object({ kind: z.literal('resumed'), effectiveDate: isoDate, notes: optionalText(500) }),
  z.object({ kind: z.literal('ended'), effectiveDate: isoDate, notes: optionalText(500) }),
  z.object({ kind: z.literal('auto_post'), autoPost: z.boolean(), notes: optionalText(500) }),
]);
export type RentContractChangeDto = z.infer<typeof rentContractChangeSchema>;

/**
 * With `limit` / `offset`: one page (gap #59), latest start first — tab (`status`), vehicle, lessor (`supplierId`),
 * start date (`fromDate` / `toDate`), branch, search by number / plate / lessor / the lessor's reference.
 * Without: the plain list (a vehicle's contracts).
 */
export const rentContractQuerySchema = documentPageQuerySchema.extend({
  vehicleId: z.guid().optional(),
  supplierId: z.guid().optional(),
  status: rentContractStatusSchema.optional(),
});
export type RentContractQueryDto = z.infer<typeof rentContractQuerySchema>;

// ── charges (RT-) ───────────────────────────────────────────────────────────

/**
 * With `limit` / `offset`: one page (gap #59), latest due first — tab (`status`), vehicle, contract, lessor
 * (`supplierId`), due date (`fromDate` / `toDate`), branch, search by number / contract / plate / lessor; totals of
 * the months' rent (voided and skipped count 0). Without: the plain list.
 */
export const rentChargeQuerySchema = documentPageQuerySchema.extend({
  vehicleId: z.guid().optional(),
  contractId: z.guid().optional(),
  status: rentChargeStatusSchema.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type RentChargeQueryDto = z.infer<typeof rentChargeQuerySchema>;

/** A draft month before posting: the amount (e.g. a part month) and a note. */
export const updateRentChargeSchema = updateOf(z
  .object({
    amountMinorUnits: positiveMinor,
    notes: optionalText(500),
  })
  .partial());
export type UpdateRentChargeDto = z.infer<typeof updateRentChargeSchema>;

export const postRentChargesSchema = z.object({
  ids: z.array(z.guid()).min(1).max(200),
});
export type PostRentChargesDto = z.infer<typeof postRentChargesSchema>;

export const generateRentChargesResultSchema = z.object({
  made: z.number().int(),
  posted: z.number().int(),
});
export type GenerateRentChargesResultDto = z.infer<typeof generateRentChargesResultSchema>;

// ── cost per vehicle ────────────────────────────────────────────────────────

export const vehicleCostKindSchema = z.enum(['fuel', 'maintenance', 'licence', 'rent', 'depreciation', 'other']);
export type VehicleCostKindDto = z.infer<typeof vehicleCostKindSchema>;

export const vehicleCostReportQuerySchema = z.object({
  from: isoDate,
  to: isoDate,
  vehicleId: z.guid().optional(),
  branchId: z.guid().optional(),
});
export type VehicleCostReportQueryDto = z.infer<typeof vehicleCostReportQuerySchema>;

export const vehicleCostRowSchema = z.object({
  vehicleId: z.guid(),
  vehicleCode: z.string(),
  vehiclePlate: z.string(),
  ownership: z.enum(['owned', 'rented']),
  branchId: z.guid(),
  /** Minor units per kind, from posted ledger lines on the vehicle's cost centre (expense accounts, net of reversals). */
  costs: z.record(vehicleCostKindSchema, z.string()),
  totalMinorUnits: z.string(),
  /** Km driven in the period from the odometer log (null with fewer than two readings). */
  km: z.number().nullable(),
  costPerKmMinorUnits: z.string().nullable(),
  liters: z.number(),
  litersPer100Km: z.number().nullable(),
  /** Fill-ups on a station's account with no station bill yet: in `liters`, not yet in `costs` (gap #117). */
  unbilledFuelMinorUnits: z.string().default('0'),
  /** Each account behind the figures, for the drill-down. */
  accounts: z.array(
    z.object({
      accountId: z.guid(),
      accountCode: z.string(),
      accountName: z.string(),
      kind: vehicleCostKindSchema,
      amountMinorUnits: z.string(),
    }),
  ),
});
export type VehicleCostRowDto = z.infer<typeof vehicleCostRowSchema>;

export const vehicleCostReportSchema = z.object({
  from: isoDate,
  to: isoDate,
  currency: z.string(),
  rows: z.array(vehicleCostRowSchema),
  totals: z.record(vehicleCostKindSchema, z.string()),
  totalMinorUnits: z.string(),
});
export type VehicleCostReportDto = z.infer<typeof vehicleCostReportSchema>;
