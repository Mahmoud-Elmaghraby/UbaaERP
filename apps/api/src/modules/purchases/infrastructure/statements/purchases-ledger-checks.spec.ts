import { grniOfLine } from './purchases-ledger-checks';

const line = (receivedQty: string, receivedValue: string, invoicedQty: string, invoicedValue: string) => ({
  received_qty: receivedQty,
  received_value: receivedValue,
  invoiced_qty: invoicedQty,
  invoiced_value: invoicedValue,
});

describe('grniOfLine (A7: what GRNI should hold for one order line)', () => {
  it('holds the whole receipt while nothing is invoiced', () => {
    expect(grniOfLine(line('10', '10000', '0', '0'))).toBe(10_000n);
  });

  it('nets to zero once everything received is invoiced, whatever the invoice price', () => {
    expect(grniOfLine(line('10', '10000', '10', '12000'))).toBe(0n);
  });

  it('keeps the receipts’ value of the units not billed yet', () => {
    expect(grniOfLine(line('10', '10000', '6', '7200'))).toBe(4_000n);
    expect(grniOfLine(line('3', '1000', '1', '400'))).toBe(667n);
  });

  it('is a debit at the invoice value for units billed before they arrived', () => {
    expect(grniOfLine(line('4', '4000', '10', '12000'))).toBe(-7_200n);
    expect(grniOfLine(line('0', '0', '5', '5000'))).toBe(-5_000n);
  });

  it('reads fractional base quantities exactly', () => {
    expect(grniOfLine(line('2.5', '2500', '0.5', '600'))).toBe(2_000n);
  });

  it('is zero for an empty line', () => {
    expect(grniOfLine(line('0', '0', '0', '0'))).toBe(0n);
  });
});
