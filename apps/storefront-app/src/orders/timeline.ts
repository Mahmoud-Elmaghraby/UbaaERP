import type { SfOrderStatus } from '@erp-platform/contracts';

export interface TimelineStep {
  status: SfOrderStatus;
  at: Date | null;
  state: 'done' | 'current' | 'todo' | 'stopped';
}

const HAPPY_PATH: SfOrderStatus[] = ['submitted', 'received', 'accepted', 'delivered', 'invoiced'];

/**
 * The steps shown under an order: the normal path with the times each was reached. A partial delivery appears
 * only when it happened; a cancelled or rejected order ends at that step.
 */
export function buildTimeline(current: SfOrderStatus, history: { status: SfOrderStatus; at: Date }[]): TimelineStep[] {
  const reachedAt = new Map<SfOrderStatus, Date>();
  for (const h of history) if (!reachedAt.has(h.status)) reachedAt.set(h.status, h.at);

  const path = [...HAPPY_PATH];
  if (reachedAt.has('partially_delivered') || current === 'partially_delivered') path.splice(path.indexOf('delivered'), 0, 'partially_delivered');

  if (current === 'cancelled' || current === 'rejected') {
    const done = path.filter((s) => reachedAt.has(s));
    return [
      ...done.map((s) => ({ status: s, at: reachedAt.get(s)!, state: 'done' as const })),
      { status: current, at: reachedAt.get(current) ?? null, state: 'stopped' },
    ];
  }

  const currentIndex = path.indexOf(current);
  return path.map((s, i) => ({
    status: s,
    at: reachedAt.get(s) ?? null,
    state: i < currentIndex ? 'done' : i === currentIndex ? 'current' : 'todo',
  }));
}
