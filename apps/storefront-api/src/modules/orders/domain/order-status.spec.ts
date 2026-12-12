import { advance, MAX_PUSH_ATTEMPTS, pushBackoffMs, statusFromSource } from './order-status';

describe('order status', () => {
  it('maps the source state (plan §4.5)', () => {
    expect(statusFromSource('draft', false)).toBe('received');
    expect(statusFromSource('confirmed', false)).toBe('accepted');
    expect(statusFromSource('partially_delivered', false)).toBe('partially_delivered');
    expect(statusFromSource('fully_delivered', false)).toBe('delivered');
    expect(statusFromSource('fully_delivered', true)).toBe('invoiced');
    expect(statusFromSource('confirmed', true)).toBe('invoiced');
    expect(statusFromSource('cancelled', true)).toBe('cancelled');
  });

  it('only moves forward, so a late event never undoes a newer one', () => {
    expect(advance('received', 'accepted')).toBe('accepted');
    expect(advance('delivered', 'accepted')).toBeNull();
    expect(advance('accepted', 'accepted')).toBeNull();
    expect(advance('submitted', 'delivered')).toBe('delivered');
  });

  it('treats cancelled and rejected as final, and never cancels an invoiced order', () => {
    expect(advance('accepted', 'cancelled')).toBe('cancelled');
    expect(advance('cancelled', 'accepted')).toBeNull();
    expect(advance('rejected', 'invoiced')).toBeNull();
    expect(advance('invoiced', 'cancelled')).toBeNull();
  });

  it('backs off exponentially, capped at an hour', () => {
    expect(pushBackoffMs(1)).toBe(30_000);
    expect(pushBackoffMs(2)).toBe(60_000);
    expect(pushBackoffMs(MAX_PUSH_ATTEMPTS)).toBe(3_600_000);
  });
});
