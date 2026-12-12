import { Money } from '@erp-platform/shared-kernel';
import { evaluateCheckout, type CheckoutRuleInputs } from './checkout-rules';

const egp = (minor: number) => Money.fromMinorUnits(minor, 'EGP');

const base: CheckoutRuleInputs = {
  total: egp(10_000),
  minimumOrder: null,
  creditLimit: egp(100_000),
  balance: egp(50_000),
  committed: egp(20_000),
  openOrders: egp(10_000),
  mode: 'warn',
  overdueMode: 'warn',
  overdueCount: 0,
};

describe('evaluateCheckout', () => {
  it('counts balance, committed and open storefront orders against the limit', () => {
    const r = evaluateCheckout(base);
    expect(r.availableMinor).toBe(20_000n);
    expect(r).toMatchObject({ overLimit: false, belowMinimum: false, hasOverdue: false, blocked: false });
  });

  it('allows a cart that uses the whole available credit, and flags one cent more', () => {
    expect(evaluateCheckout({ ...base, total: egp(20_000) }).overLimit).toBe(false);
    expect(evaluateCheckout({ ...base, total: egp(20_001) }).overLimit).toBe(true);
  });

  it('warns but does not block in warn mode; blocks in block mode; ignores the limit when off', () => {
    const over = { ...base, total: egp(30_000) };
    expect(evaluateCheckout(over)).toMatchObject({ overLimit: true, blocked: false });
    expect(evaluateCheckout({ ...over, mode: 'block' })).toMatchObject({ overLimit: true, blocked: true });
    expect(evaluateCheckout({ ...over, mode: 'off' })).toMatchObject({ overLimit: false, blocked: false });
  });

  it('has no limit when none is set', () => {
    const r = evaluateCheckout({ ...base, creditLimit: null, mode: 'block', total: egp(9_999_999) });
    expect(r).toMatchObject({ availableMinor: null, overLimit: false, blocked: false });
  });

  it('can report a negative available credit when already over the limit', () => {
    const r = evaluateCheckout({ ...base, balance: egp(120_000), total: null });
    expect(r.availableMinor).toBe(-50_000n);
    expect(r.overLimit).toBe(false); // an empty cart adds nothing
  });

  it('a customer in credit has more available than the limit', () => {
    const r = evaluateCheckout({ ...base, balance: egp(-5_000), committed: egp(0), openOrders: egp(0) });
    expect(r.availableMinor).toBe(105_000n);
  });

  it('blocks below the minimum order in any credit mode, never for an empty cart', () => {
    expect(evaluateCheckout({ ...base, minimumOrder: egp(10_001), mode: 'off' })).toMatchObject({ belowMinimum: true, blocked: true });
    expect(evaluateCheckout({ ...base, minimumOrder: egp(10_000) }).belowMinimum).toBe(false);
    expect(evaluateCheckout({ ...base, minimumOrder: egp(10_001), total: null }).belowMinimum).toBe(false);
  });

  it('applies the overdue-invoice rule like the credit rule', () => {
    expect(evaluateCheckout({ ...base, overdueCount: 2 })).toMatchObject({ hasOverdue: true, blocked: false });
    expect(evaluateCheckout({ ...base, overdueCount: 2, overdueMode: 'block' })).toMatchObject({ hasOverdue: true, blocked: true });
    expect(evaluateCheckout({ ...base, overdueCount: 2, overdueMode: 'off' })).toMatchObject({ hasOverdue: false, blocked: false });
  });

  it('does not compare amounts in another currency', () => {
    const r = evaluateCheckout({ ...base, total: Money.fromMinorUnits(999_999, 'USD'), minimumOrder: egp(50_000), mode: 'block' });
    expect(r).toMatchObject({ overLimit: false, belowMinimum: false, blocked: false });
  });
});
