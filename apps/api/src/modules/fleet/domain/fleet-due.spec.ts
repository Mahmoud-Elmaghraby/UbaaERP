import { addMonths, daysBetween, documentStatus, odometerClash, previousDay, servicePlanDue } from './fleet-due';

describe('fleet date helpers', () => {
  it('counts days and clamps months to the month end', () => {
    expect(daysBetween('2026-11-30', '2026-12-02')).toBe(2);
    expect(daysBetween('2026-12-02', '2026-11-30')).toBe(-2);
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(previousDay('2026-03-01')).toBe('2026-02-28');
  });
});

describe('documentStatus', () => {
  const base = { expiryDate: '2026-12-31', remindDays: 30, renewed: false };
  it('is valid before the remind window, due soon inside it (expiry day included), expired after', () => {
    expect(documentStatus({ ...base, today: '2026-11-01' })).toEqual({ status: 'valid', daysLeft: 60 });
    expect(documentStatus({ ...base, today: '2026-12-01' })).toEqual({ status: 'due_soon', daysLeft: 30 });
    expect(documentStatus({ ...base, today: '2026-12-31' })).toEqual({ status: 'due_soon', daysLeft: 0 });
    expect(documentStatus({ ...base, today: '2027-01-02' })).toEqual({ status: 'expired', daysLeft: -2 });
  });
  it('a renewed row is never an alert', () => {
    expect(documentStatus({ ...base, renewed: true, today: '2027-01-02' }).status).toBe('renewed');
  });
});

describe('servicePlanDue', () => {
  const plan = { intervalKm: 5000, intervalMonths: 3, remindKm: 500, remindDays: 14, today: '2026-11-30' };

  it('is unknown with nothing to count from', () => {
    expect(servicePlanDue({ ...plan, lastDate: null, lastOdometer: null, currentOdometer: 12000 }).status).toBe('unknown');
  });

  it('is ok well before both limits', () => {
    const due = servicePlanDue({ ...plan, lastDate: '2026-11-01', lastOdometer: 10000, currentOdometer: 11000 });
    expect(due).toEqual({ nextDueDate: '2027-02-01', nextDueOdometer: 15000, daysLeft: 63, kmLeft: 4000, status: 'ok' });
  });

  it('is due soon when the km run out first', () => {
    expect(servicePlanDue({ ...plan, lastDate: '2026-11-01', lastOdometer: 10000, currentOdometer: 14600 }).status).toBe('due_soon');
  });

  it('is overdue when the date passed even though km remain', () => {
    const due = servicePlanDue({ ...plan, lastDate: '2026-08-01', lastOdometer: 10000, currentOdometer: 11000 });
    expect(due.status).toBe('overdue');
    expect(due.daysLeft).toBe(-29);
  });

  it('is overdue at the due km exactly', () => {
    expect(servicePlanDue({ ...plan, lastDate: '2026-11-01', lastOdometer: 10000, currentOdometer: 15000 }).status).toBe('overdue');
  });

  it('works on months only (no km interval)', () => {
    const due = servicePlanDue({ ...plan, intervalKm: null, lastDate: '2026-09-10', lastOdometer: null, currentOdometer: 0 });
    expect(due).toMatchObject({ nextDueDate: '2026-12-10', nextDueOdometer: null, kmLeft: null, status: 'due_soon' });
  });
});

describe('odometerClash', () => {
  const log = [
    { readingDate: '2026-11-01', reading: 10000 },
    { readingDate: '2026-11-20', reading: 12000 },
  ];
  it('accepts a reading between its neighbours', () => {
    expect(odometerClash(log, { readingDate: '2026-11-10', reading: 11000 })).toBeNull();
    expect(odometerClash(log, { readingDate: '2026-11-25', reading: 12000 })).toBeNull();
  });
  it('refuses a reading below an earlier one or above a later one', () => {
    expect(odometerClash(log, { readingDate: '2026-11-25', reading: 11900 })).toEqual(log[1]);
    expect(odometerClash(log, { readingDate: '2026-11-10', reading: 12500 })).toEqual(log[1]);
  });
});
