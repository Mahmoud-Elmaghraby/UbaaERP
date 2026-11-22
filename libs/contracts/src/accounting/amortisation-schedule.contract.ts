import { z } from 'zod';

/*
 * Prepaid expenses / deferred revenue schedules (migration 0136). Amounts
 * are minor-unit integer strings in the tenant currency — never floats.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO date (YYYY-MM-DD)');
const minor = z.string().regex(/^\d+$/, 'Must be a non-negative integer string');

export const amortisationKindSchema = z.enum(['prepaid_expense', 'deferred_revenue']);
export type AmortisationKindDto = z.infer<typeof amortisationKindSchema>;

export const amortisationStatusSchema = z.enum(['draft', 'active', 'completed', 'cancelled']);
export type AmortisationStatusDto = z.infer<typeof amortisationStatusSchema>;

/** scheduled = not due yet; due = month ended, waiting for the run; failed = last attempt failed (e.g. closed period); in_review = entry made as a draft awaiting approval. */
export const amortisationLineStatusSchema = z.enum(['scheduled', 'due', 'failed', 'in_review', 'posted']);
export type AmortisationLineStatusDto = z.infer<typeof amortisationLineStatusSchema>;

export const amortisationLineSchema = z.object({
  id: z.string().uuid(),
  lineNo: z.number().int().positive(),
  periodEnd: isoDate,
  amountMinorUnits: minor,
  status: amortisationLineStatusSchema,
  journalEntryId: z.string().uuid().nullable(),
  journalEntryNumber: z.string().nullable(),
  postedAt: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type AmortisationLineDto = z.infer<typeof amortisationLineSchema>;

export const amortisationScheduleSchema = z.object({
  id: z.string().uuid(),
  kind: amortisationKindSchema,
  name: z.string(),
  totalMinorUnits: minor,
  /** First day of the first month released. */
  startMonth: isoDate,
  months: z.number().int().positive(),
  balanceAccountId: z.string().uuid(),
  pnlAccountId: z.string().uuid(),
  costCenterId: z.string().uuid().nullable(),
  branchId: z.string().uuid().nullable(),
  status: amortisationStatusSchema,
  notes: z.string().nullable(),
  /** Sum of the months already released (an entry exists). */
  releasedMinorUnits: minor,
  remainingMinorUnits: minor,
  releasedMonths: z.number().int(),
  /** Month end of the next unreleased month, if any. */
  nextPeriodEnd: isoDate.nullable(),
});
export type AmortisationScheduleDto = z.infer<typeof amortisationScheduleSchema>;

export type AmortisationScheduleDetailDto = AmortisationScheduleDto & { lines: AmortisationLineDto[] };

export const saveAmortisationScheduleSchema = z.object({
  kind: amortisationKindSchema,
  name: z.string().trim().min(1).max(160),
  totalMinorUnits: minor.refine((v) => BigInt(v) > 0n, 'Must be greater than zero'),
  /** Any date in the first month; stored as that month's first day. */
  startMonth: isoDate,
  months: z.number().int().min(1).max(600),
  balanceAccountId: z.string().uuid(),
  pnlAccountId: z.string().uuid(),
  costCenterId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});
export type SaveAmortisationScheduleDto = z.infer<typeof saveAmortisationScheduleSchema>;

export const amortisationRunResultSchema = z.object({
  posted: z.number().int(),
  totalMinorUnits: minor,
  failed: z.array(
    z.object({
      scheduleId: z.string().uuid(),
      scheduleName: z.string(),
      periodEnd: isoDate,
      error: z.string(),
    }),
  ),
});
export type AmortisationRunResultDto = z.infer<typeof amortisationRunResultSchema>;
