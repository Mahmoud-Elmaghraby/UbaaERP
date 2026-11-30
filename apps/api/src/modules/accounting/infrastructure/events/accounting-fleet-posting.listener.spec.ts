import { fleetCostLines } from './accounting-fleet-posting.listener';
import type { FleetCostLine } from '../../../../shared/events/fleet-cost-event';

const line = (costCenterId: string | null, amount: string, account = 'fuel'): FleetCostLine => ({
  categoryId: account,
  categoryName: account,
  categoryAccountId: account,
  costCenterId,
  amountMinorUnits: amount,
  description: null,
});
const accounts = (credit: string) => ({ expenseAccount: (l: FleetCostLine) => l.categoryAccountId!, creditAccount: credit });

describe('fleetCostLines', () => {
  it('debits the item on the vehicle cost centre and credits the treasury', () => {
    expect(fleetCostLines({ credit: { kind: 'treasury', treasuryId: 't1' }, lines: [line('cc1', '50000')] }, accounts('cash'))).toEqual([
      { accountId: 'fuel', debitAmountMinorUnits: '50000', creditAmountMinorUnits: '0', costCenterId: 'cc1' },
      { accountId: 'cash', debitAmountMinorUnits: '0', creditAmountMinorUnits: '50000' },
    ]);
  });

  it('nets per account and cost centre and names the supplier on payables', () => {
    const lines = fleetCostLines(
      { credit: { kind: 'supplier', supplierId: 's1' }, lines: [line('cc1', '100'), line('cc2', '250'), line('cc1', '50'), line('cc1', '0')] },
      accounts('ap'),
    );
    expect(lines).toEqual([
      { accountId: 'fuel', debitAmountMinorUnits: '150', creditAmountMinorUnits: '0', costCenterId: 'cc1' },
      { accountId: 'fuel', debitAmountMinorUnits: '250', creditAmountMinorUnits: '0', costCenterId: 'cc2' },
      { accountId: 'ap', debitAmountMinorUnits: '0', creditAmountMinorUnits: '400', supplierId: 's1' },
    ]);
  });

  it('leaves the cost centre off a line without one and posts nothing for zero', () => {
    expect(fleetCostLines({ credit: { kind: 'treasury', treasuryId: 't1' }, lines: [line(null, '10', 'licence')] }, accounts('cash'))[0]).toEqual({
      accountId: 'licence',
      debitAmountMinorUnits: '10',
      creditAmountMinorUnits: '0',
    });
    expect(fleetCostLines({ credit: { kind: 'treasury', treasuryId: 't1' }, lines: [line('cc1', '0')] }, accounts('cash'))).toEqual([]);
  });
});
