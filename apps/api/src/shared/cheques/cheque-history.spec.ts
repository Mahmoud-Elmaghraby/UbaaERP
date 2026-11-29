import { BusinessRuleError } from '../errors/domain-errors';
import { branchSourceLookup, branchSourceType } from '../branches/branch-resolver';
import { assertChequeDateNotBefore, chequeDetailChanges, chequeNotInStatus } from './cheque-history';

describe('cheque corrections (gap #46)', () => {
  it('lists only the details that really change', () => {
    const before = { number: '1001', bank: 'CIB', dueDate: '2026-12-01' };
    expect(chequeDetailChanges(before, { number: '1001', bank: 'NBE' })).toEqual({ bank: { from: 'CIB', to: 'NBE' } });
    expect(chequeDetailChanges(before, { dueDate: '2026-12-15', bank: null })).toEqual({
      dueDate: { from: '2026-12-01', to: '2026-12-15' },
      bank: { from: 'CIB', to: null },
    });
    expect(chequeDetailChanges(before, {})).toEqual({});
  });

  it('refuses a correction dated before the step it corrects', () => {
    expect(() => assertChequeDateNotBefore('2026-11-01', '2026-11-05')).toThrow(BusinessRuleError);
    expect(() => assertChequeDateNotBefore('2026-11-05', '2026-11-05')).not.toThrow();
    expect(() => assertChequeDateNotBefore('2026-11-01', null)).not.toThrow();
  });

  it('names the statuses in Arabic in the error', () => {
    const err = chequeNotInStatus({ cheque_number: '77', payment_number: 'PR-1', cheque_status: 'collected', status: 'posted' }, 'bounced');
    expect(err.code).toBe('CHEQUE.WRONG_STATUS');
    expect(err.params).toMatchObject({ number: '77', status: 'محصّل', expected: 'مرتد' });
  });

  it('books each step’s entry (keyed by its event) to the cheque document’s branch', () => {
    const id = '0b6c3c2e-1d3c-4c55-9a1e-5ab0f5d9e001';
    expect(branchSourceType(`cheque_bounced:${id}`)).toBe('cheque_bounced');
    expect(branchSourceType(`cheque_collected_reversal:${id}`)).toBe('cheque_collected');
    expect(branchSourceLookup(`cheque_bounced_reversal:${id}`)).toEqual({ kind: 'table', table: 'payments_received' });
    expect(branchSourceLookup(`cheque_cleared_reversal:${id}`)).toEqual({ kind: 'table', table: 'supplier_payments' });
    expect(branchSourceLookup(`cheque_issued_bounced:${id}`)).toEqual({ kind: 'table', table: 'supplier_payments' });
  });
});
