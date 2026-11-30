/**
 * Light fleet (migration 0160): when a renewal or a maintenance falls due. Pure functions — no database.
 *
 * A renewal (licence, insurance…) is "due soon" from `remindDays` before its expiry and "expired" after it.
 * A maintenance plan counts from the last record that included its service type (else the plan's baseline):
 * due at last date + interval months and / or last odometer + interval km, whichever comes first; "due soon"
 * inside the plan's remind-before days / km; "overdue" once either is passed. With nothing to count from the
 * plan's status is "unknown" (the vehicle has no record of that service and no baseline was set).
 */

export type DocumentStatus = 'valid' | 'due_soon' | 'expired' | 'renewed';
export type ServiceDueStatus = 'ok' | 'due_soon' | 'overdue' | 'unknown';

const DAY_MS = 86_400_000;

function utc(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((utc(to) - utc(from)) / DAY_MS);
}

/** `isoDate` plus `months` calendar months, clamped to the month's last day (Jan 31 + 1 → Feb 28/29). */
export function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/** The day before `isoDate`. */
export function previousDay(isoDate: string): string {
  return new Date(utc(isoDate) - DAY_MS).toISOString().slice(0, 10);
}

export function documentStatus(input: { expiryDate: string; remindDays: number; renewed: boolean; today: string }): {
  status: DocumentStatus;
  daysLeft: number;
} {
  const daysLeft = daysBetween(input.today, input.expiryDate);
  if (input.renewed) return { status: 'renewed', daysLeft };
  if (daysLeft < 0) return { status: 'expired', daysLeft };
  if (daysLeft <= input.remindDays) return { status: 'due_soon', daysLeft };
  return { status: 'valid', daysLeft };
}

export interface ServicePlanDueInput {
  intervalKm: number | null;
  intervalMonths: number | null;
  remindKm: number;
  remindDays: number;
  /** The last time it was done (a record or the baseline). */
  lastDate: string | null;
  lastOdometer: number | null;
  /** The vehicle's latest odometer reading. */
  currentOdometer: number;
  today: string;
}

export interface ServicePlanDue {
  nextDueDate: string | null;
  nextDueOdometer: number | null;
  daysLeft: number | null;
  kmLeft: number | null;
  status: ServiceDueStatus;
}

export function servicePlanDue(input: ServicePlanDueInput): ServicePlanDue {
  const nextDueDate = input.intervalMonths !== null && input.lastDate ? addMonths(input.lastDate, input.intervalMonths) : null;
  const nextDueOdometer = input.intervalKm !== null && input.lastOdometer !== null ? round1(input.lastOdometer + input.intervalKm) : null;
  const daysLeft = nextDueDate ? daysBetween(input.today, nextDueDate) : null;
  const kmLeft = nextDueOdometer !== null ? round1(nextDueOdometer - input.currentOdometer) : null;
  if (daysLeft === null && kmLeft === null) return { nextDueDate, nextDueOdometer, daysLeft, kmLeft, status: 'unknown' };
  let status: ServiceDueStatus = 'ok';
  if ((daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft <= 0)) status = 'overdue';
  else if ((daysLeft !== null && daysLeft <= input.remindDays) || (kmLeft !== null && kmLeft <= input.remindKm)) status = 'due_soon';
  return { nextDueDate, nextDueOdometer, daysLeft, kmLeft, status };
}

export interface OdometerPoint {
  readingDate: string;
  reading: number;
}

/**
 * A new reading must fit between its neighbours: not below any reading dated on or before it, and not above
 * any reading dated after it (the odometer never goes backwards). Returns the reading it clashes with, or null.
 */
export function odometerClash(existing: readonly OdometerPoint[], candidate: OdometerPoint): OdometerPoint | null {
  for (const point of existing) {
    if (point.readingDate <= candidate.readingDate && point.reading > candidate.reading) return point;
    if (point.readingDate > candidate.readingDate && point.reading < candidate.reading) return point;
  }
  return null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
