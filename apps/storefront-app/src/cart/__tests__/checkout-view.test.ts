import type { SfCheckoutChecksDto } from '@erp-platform/contracts';
import { absMoney, checkoutView } from '../checkout-view';

const egp = (minor: number) => ({ amountMinorUnits: String(minor), currency: 'EGP' });
const checks = (patch: Partial<SfCheckoutChecksDto> = {}): SfCheckoutChecksDto => ({
  belowMinimum: false,
  creditMode: 'warn',
  creditLimit: egp(100_000),
  availableCredit: egp(40_000),
  overLimit: false,
  overdueMode: 'warn',
  overdueCount: 0,
  overdueAmount: egp(0),
  hasOverdue: false,
  blocked: false,
  ...patch,
});

describe('checkoutView', () => {
  it('shows how much is missing to the minimum order, and nothing once reached', () => {
    const below = checkoutView({ total: egp(15_000), minimumOrder: egp(20_000), checks: checks({ belowMinimum: true, blocked: true }) });
    expect(below.minimum).toEqual({ amount: egp(20_000), remaining: egp(5_000), progress: 0.75 });
    expect(below.blocked).toBe(true);
    const met = checkoutView({ total: egp(25_000), minimumOrder: egp(20_000), checks: checks() });
    expect(met.minimum).toEqual({ amount: egp(20_000), remaining: null, progress: 1 });
    expect(checkoutView({ total: egp(1), minimumOrder: null, checks: checks() }).minimum).toBeNull();
  });

  it('shows the credit left after this order and how much of the limit it uses', () => {
    const v = checkoutView({ total: egp(30_000), minimumOrder: null, checks: checks() });
    expect(v.credit).toEqual({ limit: egp(100_000), available: egp(40_000), afterOrder: egp(10_000), used: 0.9, tone: 'ok' });
  });

  it('warns or blocks over the limit, per the shop setting', () => {
    const over = { total: egp(50_000), minimumOrder: null };
    const warn = checkoutView({ ...over, checks: checks({ overLimit: true }) });
    expect(warn.credit).toMatchObject({ afterOrder: egp(-10_000), used: 1, tone: 'warn' });
    expect(warn.blocked).toBe(false);
    const block = checkoutView({ ...over, checks: checks({ overLimit: true, creditMode: 'block', blocked: true }) });
    expect(block.credit?.tone).toBe('block');
    expect(block.blocked).toBe(true);
  });

  it('hides the credit panel when the shop does not check credit or there is no limit', () => {
    expect(checkoutView({ total: egp(1), minimumOrder: null, checks: checks({ creditMode: 'off' }) }).credit).toBeNull();
    expect(checkoutView({ total: egp(1), minimumOrder: null, checks: checks({ creditLimit: null, availableCredit: null }) }).credit).toBeNull();
  });

  it('reports overdue invoices with the tone of the shop rule', () => {
    const v = checkoutView({ total: egp(1), minimumOrder: null, checks: checks({ hasOverdue: true, overdueCount: 2, overdueAmount: egp(7_000), overdueMode: 'block', blocked: true }) });
    expect(v.overdue).toEqual({ count: 2, amount: egp(7_000), tone: 'block' });
  });

  it('judges nothing when the server could not read the shop rules', () => {
    expect(checkoutView({ total: egp(1), minimumOrder: null, checks: null })).toEqual({ minimum: null, credit: null, overdue: null, blocked: false });
  });

  it('absMoney drops the sign', () => {
    expect(absMoney(egp(-10_000))).toEqual(egp(10_000));
  });
});
