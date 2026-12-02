import { amountOn, dueRentMonths, isPausedOn, nextRentDue, type RentScheduleEvent } from './rent-schedule';

const created = (date: string, amount: bigint, order = 0): RentScheduleEvent => ({ kind: 'created', effectiveDate: date, amountMinor: amount, order });
const ev = (kind: RentScheduleEvent['kind'], date: string, order: number, amount: bigint | null = null): RentScheduleEvent => ({
  kind,
  effectiveDate: date,
  amountMinor: amount,
  order,
});

describe('rent schedule', () => {
  it('charges every month on the start day up to today', () => {
    const due = dueRentMonths({ startDate: '2026-01-15', endDate: null, returnDate: null, events: [created('2026-01-15', 500000n)] }, '2026-04-15');
    expect(due.map((d) => d.dueDate)).toEqual(['2026-01-15', '2026-02-15', '2026-03-15', '2026-04-15']);
    expect(due.every((d) => d.amountMinor === 500000n)).toBe(true);
  });

  it('keeps a 31st on month ends (counted from the start)', () => {
    const due = dueRentMonths({ startDate: '2026-01-31', endDate: null, returnDate: null, events: [created('2026-01-31', 1n)] }, '2026-04-30');
    expect(due.map((d) => d.dueDate)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  });

  it('uses the amount in force on each due date', () => {
    const events = [created('2026-01-01', 1000n), ev('amount_changed', '2026-03-01', 1, 1200n)];
    const due = dueRentMonths({ startDate: '2026-01-01', endDate: null, returnDate: null, events }, '2026-04-01');
    expect(due.map((d) => d.amountMinor)).toEqual([1000n, 1000n, 1200n, 1200n]);
    expect(amountOn(events, '2026-02-28')).toBe(1000n);
  });

  it('skips paused months without catching up after the resume', () => {
    const events = [created('2026-01-01', 1000n), ev('paused', '2026-02-10', 1), ev('resumed', '2026-04-05', 2)];
    const due = dueRentMonths({ startDate: '2026-01-01', endDate: null, returnDate: null, events }, '2026-06-01');
    expect(due.map((d) => d.dueDate)).toEqual(['2026-01-01', '2026-02-01', '2026-05-01', '2026-06-01']);
    expect(isPausedOn(events, '2026-04-01')).toBe(true);
    expect(isPausedOn(events, '2026-04-05')).toBe(false);
  });

  it('stops at the planned end (inclusive) and before the return date', () => {
    const planned = dueRentMonths({ startDate: '2026-01-01', endDate: '2026-03-01', returnDate: null, events: [created('2026-01-01', 1n)] }, '2026-12-31');
    expect(planned.map((d) => d.dueDate)).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
    const returned = dueRentMonths({ startDate: '2026-01-01', endDate: null, returnDate: '2026-03-01', events: [created('2026-01-01', 1n)] }, '2026-12-31');
    expect(returned.map((d) => d.dueDate)).toEqual(['2026-01-01', '2026-02-01']);
  });

  it('makes nothing before the start', () => {
    expect(dueRentMonths({ startDate: '2026-05-01', endDate: null, returnDate: null, events: [created('2026-05-01', 1n)] }, '2026-04-30')).toEqual([]);
  });

  it('gives the next due date while running', () => {
    const input = { startDate: '2026-01-10', endDate: '2026-06-30', returnDate: null, events: [created('2026-01-10', 1n)] };
    expect(nextRentDue(input, '2026-03-10', false)).toBe('2026-04-10');
    expect(nextRentDue(input, '2026-06-10', false)).toBeNull();
    expect(nextRentDue(input, '2026-03-10', true)).toBeNull();
  });
});
