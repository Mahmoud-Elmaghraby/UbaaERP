/**
 * Light fleet, part 3a (migration 0162): which months a rent contract charges, and at what amount. Pure — no database.
 *
 * The rent is due on the contract's start day every month (start + k months, the day clamped to short months, always
 * counted from the start so a 31st keeps landing on month ends). A month is charged when its due date is
 *  - on / after the start and on / before the planned end date (inclusive),
 *  - before the return date (the vehicle handed back on a due date owes nothing for that new month),
 *  - not inside a pause (a pause from P to a resume on R skips every due date in [P, R) — nothing is caught up),
 *  - on / before today (a month is made on its due date, not ahead of it).
 * Its amount is the last amount set on / before its due date (the contract's first amount, then each change).
 * No proration: a part month is the full monthly amount unless the reviewer edits the draft.
 */
import { addMonths } from './fleet-due';

export type RentEventKind = 'created' | 'amount_changed' | 'paused' | 'resumed' | 'ended' | 'auto_post_on' | 'auto_post_off';

export interface RentScheduleEvent {
  kind: RentEventKind;
  effectiveDate: string;
  /** Minor units, on 'created' and 'amount_changed'. */
  amountMinor: bigint | null;
  /** Ties on the same date keep the order they were made in. */
  order: number;
}

export interface RentScheduleInput {
  startDate: string;
  endDate: string | null;
  returnDate: string | null;
  events: RentScheduleEvent[];
}

export interface RentDue {
  dueDate: string;
  amountMinor: bigint;
}

/** Safety cap on how many months one call walks (a contract started decades ago can't loop for ever). */
const MAX_MONTHS = 600;

/** The due date of month k (k = 0 is the start). */
export function rentDueDate(startDate: string, k: number): string {
  return addMonths(startDate, k);
}

function sorted(events: RentScheduleEvent[]): RentScheduleEvent[] {
  return [...events].sort((a, b) => (a.effectiveDate === b.effectiveDate ? a.order - b.order : a.effectiveDate < b.effectiveDate ? -1 : 1));
}

/** Whether a due date falls inside a pause, by the last pause / resume on or before it. */
export function isPausedOn(events: RentScheduleEvent[], date: string): boolean {
  let paused = false;
  for (const e of sorted(events)) {
    if (e.effectiveDate > date) break;
    if (e.kind === 'paused') paused = true;
    else if (e.kind === 'resumed') paused = false;
  }
  return paused;
}

/** The amount in force on a date (the last 'created' / 'amount_changed' on or before it); null before the start. */
export function amountOn(events: RentScheduleEvent[], date: string): bigint | null {
  let amount: bigint | null = null;
  for (const e of sorted(events)) {
    if (e.effectiveDate > date) break;
    if ((e.kind === 'created' || e.kind === 'amount_changed') && e.amountMinor !== null) amount = e.amountMinor;
  }
  return amount;
}

/** Whether a due date is inside the contract's life (start … planned end, before the return). */
function withinLife(input: RentScheduleInput, due: string): boolean {
  if (due < input.startDate) return false;
  if (input.endDate && due > input.endDate) return false;
  if (input.returnDate && due >= input.returnDate) return false;
  return true;
}

/** Every month charged up to `today`, oldest first. */
export function dueRentMonths(input: RentScheduleInput, today: string): RentDue[] {
  const result: RentDue[] = [];
  for (let k = 0; k < MAX_MONTHS; k++) {
    const due = rentDueDate(input.startDate, k);
    if (due > today) break;
    if (!withinLife(input, due)) {
      if ((input.endDate && due > input.endDate) || (input.returnDate && due >= input.returnDate)) break;
      continue;
    }
    if (isPausedOn(input.events, due)) continue;
    const amount = amountOn(input.events, due);
    if (amount === null) continue;
    result.push({ dueDate: due, amountMinor: amount });
  }
  return result;
}

/** The next due date after `today` that would be charged (null when none: paused, ended or past the end). */
export function nextRentDue(input: RentScheduleInput, today: string, paused: boolean): string | null {
  if (paused || input.returnDate) return null;
  for (let k = 0; k < MAX_MONTHS; k++) {
    const due = rentDueDate(input.startDate, k);
    if (due <= today) continue;
    if (input.endDate && due > input.endDate) return null;
    return due;
  }
  return null;
}
