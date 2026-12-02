import { blockingTrip, markAllowed, pendingAfter, tripAllows, tripDistance } from './trip-rules';

describe('trip rules (migration 0163)', () => {
  it('follows planned → out → returned, cancel only while planned', () => {
    expect(tripAllows('planned', 'out')).toBe(true);
    expect(tripAllows('out', 'out')).toBe(false);
    expect(tripAllows('out', 'return')).toBe(true);
    expect(tripAllows('planned', 'return')).toBe(false);
    expect(tripAllows('planned', 'cancel')).toBe(true);
    expect(tripAllows('out', 'cancel')).toBe(false);
    expect(tripAllows('returned', 'edit')).toBe(false);
    expect(tripAllows('returned', 'notes')).toBe(true);
    expect(tripAllows('cancelled', 'notes')).toBe(false);
  });

  it('loads notes only while planned and marks them while out or after the return', () => {
    expect(tripAllows('planned', 'load')).toBe(true);
    expect(tripAllows('out', 'load')).toBe(false);
    expect(markAllowed('planned', 'delivered')).toBe(false);
    expect(markAllowed('out', 'pending')).toBe(true);
    expect(markAllowed('returned', 'returned')).toBe(true);
    expect(markAllowed('returned', 'pending')).toBe(false);
    expect(markAllowed('cancelled', 'delivered')).toBe(false);
  });

  it('finds the live trip holding a delivery note', () => {
    expect(blockingTrip([])).toBeUndefined();
    expect(blockingTrip([{ tripStatus: 'cancelled', result: 'pending' }])).toBeUndefined();
    expect(blockingTrip([{ tripStatus: 'returned', result: 'returned' }])).toBeUndefined();
    expect(blockingTrip([{ tripStatus: 'returned', result: 'delivered' }])).toBeDefined();
    expect(blockingTrip([{ tripStatus: 'returned', result: 'returned' }, { tripStatus: 'planned', result: 'pending' }])?.tripStatus).toBe('planned');
    expect(blockingTrip([{ tripStatus: 'out', result: 'returned' }])).toBeDefined();
  });

  it('measures the distance only when both readings are known', () => {
    expect(tripDistance(1000, 1085.5)).toBe(85.5);
    expect(tripDistance(null, 1085)).toBeNull();
    expect(tripDistance(1000, null)).toBeNull();
    expect(tripDistance(0.1, 0.3)).toBe(0.2);
  });

  it('counts the notes still pending after the marks given with the return', () => {
    const current = [
      { deliveryId: 'a', result: 'pending' as const },
      { deliveryId: 'b', result: 'delivered' as const },
      { deliveryId: 'c', result: 'pending' as const },
    ];
    expect(pendingAfter(current, [])).toBe(2);
    expect(pendingAfter(current, [{ deliveryId: 'a', result: 'returned' }])).toBe(1);
    expect(pendingAfter(current, [{ deliveryId: 'a', result: 'delivered' }, { deliveryId: 'c', result: 'returned' }])).toBe(0);
    expect(pendingAfter(current, [{ deliveryId: 'x', result: 'delivered' }])).toBe(2);
  });
});
