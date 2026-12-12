import { availableCredit, balanceState, formatDay, periodRange } from '../account-logic';

const egp = (minor: number) => ({ amountMinorUnits: String(minor), currency: 'EGP' });

describe('account logic', () => {
  it('reads the balance sign: positive owes, negative is a credit, zero settled', () => {
    expect(balanceState(egp(1500))).toEqual({ state: 'owes', amount: egp(1500) });
    expect(balanceState(egp(-111936))).toEqual({ state: 'credit', amount: egp(111936) });
    expect(balanceState(egp(0)).state).toBe('settled');
  });

  it('computes available credit, adding a credit balance and never going below zero', () => {
    expect(availableCredit(null, egp(10))).toBeNull();
    expect(availableCredit(egp(1000), egp(300))).toEqual(egp(700));
    expect(availableCredit(egp(1000), egp(-200))).toEqual(egp(1200));
    expect(availableCredit(egp(1000), egp(1500))).toEqual(egp(0));
  });

  it('builds statement periods ending today, across a year boundary', () => {
    const today = new Date(2026, 1, 15); // 15 Feb 2026
    expect(periodRange('month', today)).toEqual({ from: '2026-02-01', to: '2026-02-15' });
    expect(periodRange('quarter', today)).toEqual({ from: '2025-12-01', to: '2026-02-15' });
    expect(periodRange('year', today)).toEqual({ from: '2026-01-01', to: '2026-02-15' });
    expect(periodRange('all', today)).toEqual({});
  });

  it('formats a day as dd/mm/yyyy', () => {
    expect(formatDay('2026-10-05')).toBe('05/10/2026');
  });
});
