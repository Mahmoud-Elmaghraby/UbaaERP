import { branchSourceLookup, branchSourceType } from './branch-resolver';

describe('branchSourceType', () => {
  it('maps a cancellation / reversal entry to the document it undoes', () => {
    expect(branchSourceType('treasury_voucher_cancellation')).toBe('treasury_voucher');
    expect(branchSourceType('customer_refund_cancel')).toBe('customer_refund');
    expect(branchSourceType('payment_received:void')).toBe('payment_received');
    expect(branchSourceType('sales_invoice_reversal')).toBe('sales_invoice');
  });

  it('maps a per-allocation exchange difference to its payment', () => {
    expect(branchSourceType('payment_fx:3f6c…')).toBe('payment_fx');
  });

  it('leaves an unknown base alone (no accidental stripping)', () => {
    expect(branchSourceType('something_cancel')).toBe('something_cancel');
    expect(branchSourceType('sales_invoice')).toBe('sales_invoice');
  });
});

describe('branchSourceLookup', () => {
  /**
   * Every sourceReferenceType the Accounting outbox listeners book
   * (modules/accounting/infrastructure/events/*.ts). Before 2026-11-20 the cancellation types,
   * cheque status entries, HR money entries and exchange differences fell through to the main
   * branch. Party opening balances have no branch (main branch is correct) and the inventory_* /
   * stock_* types resolve through their stock movements.
   */
  it.each([
    ['sales_invoice', { kind: 'table', table: 'sales_invoices' }],
    ['sales_credit_note', { kind: 'table', table: 'sales_credit_notes' }],
    ['purchase_invoice', { kind: 'table', table: 'purchase_invoices' }],
    ['purchase_debit_note', { kind: 'table', table: 'purchase_debit_notes' }],
    ['payment_received', { kind: 'table', table: 'payments_received' }],
    ['supplier_payment', { kind: 'table', table: 'supplier_payments' }],
    ['customer_refund', { kind: 'table', table: 'customer_refunds' }],
    ['customer_refund_cancel', { kind: 'table', table: 'customer_refunds' }],
    ['pos_session', { kind: 'table', table: 'pos_sessions' }],
    ['channel_settlement', { kind: 'table', table: 'channel_settlements' }],
    ['treasury_voucher', { kind: 'table', table: 'treasury_vouchers' }],
    ['treasury_voucher_cancellation', { kind: 'table', table: 'treasury_vouchers' }],
    ['treasury_opening_balance', { kind: 'table', table: 'treasuries' }],
    ['hr_payroll', { kind: 'table', table: 'hr_payroll_runs' }],
    ['cheque_collected', { kind: 'table', table: 'payments_received' }],
    ['cheque_bounced', { kind: 'table', table: 'payments_received' }],
    ['cheque_cleared', { kind: 'table', table: 'supplier_payments' }],
    ['hr_payroll_payment', { kind: 'treasury', table: 'hr_payroll_payments' }],
    ['hr_loan', { kind: 'treasury', table: 'hr_loans' }],
    ['hr_loan_repayment', { kind: 'treasury', table: 'hr_loan_repayments' }],
    ['payment_fx:alloc-1', { kind: 'payment' }],
    ['goods_receipt_exchange_difference', { kind: 'goods_receipt' }],
    ['stock_consumption', { kind: 'stock' }],
    ['stock_restoration', { kind: 'stock' }],
    ['inventory_stock_adjustment', { kind: 'stock' }],
  ])('%s', (sourceType, expected) => {
    expect(branchSourceLookup(sourceType)).toEqual(expected);
  });
});
