import { buildTimeline } from '../timeline';

const at = (m: number) => new Date(Date.UTC(2026, 11, 12, 10, m));

describe('order timeline', () => {
  it('marks reached steps done, the current one current, the rest todo', () => {
    const steps = buildTimeline('accepted', [
      { status: 'submitted', at: at(0) },
      { status: 'received', at: at(1) },
      { status: 'accepted', at: at(5) },
    ]);
    expect(steps.map((s) => [s.status, s.state])).toEqual([
      ['submitted', 'done'],
      ['received', 'done'],
      ['accepted', 'current'],
      ['delivered', 'todo'],
      ['invoiced', 'todo'],
    ]);
    expect(steps[2].at).toEqual(at(5));
  });

  it('shows a partial delivery only when it happened', () => {
    expect(buildTimeline('received', []).some((s) => s.status === 'partially_delivered')).toBe(false);
    const steps = buildTimeline('partially_delivered', [{ status: 'partially_delivered', at: at(9) }]);
    expect(steps.map((s) => s.status)).toEqual(['submitted', 'received', 'accepted', 'partially_delivered', 'delivered', 'invoiced']);
  });

  it('ends a cancelled order at the cancellation', () => {
    const steps = buildTimeline('cancelled', [
      { status: 'submitted', at: at(0) },
      { status: 'received', at: at(1) },
      { status: 'cancelled', at: at(7) },
    ]);
    expect(steps.map((s) => [s.status, s.state])).toEqual([
      ['submitted', 'done'],
      ['received', 'done'],
      ['cancelled', 'stopped'],
    ]);
  });
});
