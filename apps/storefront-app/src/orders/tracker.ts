import type { SfOrderStatus } from '@erp-platform/contracts';

/** The four steps the customer follows an order through. */
export const TRACKER_STEPS = ['sent', 'received', 'preparing', 'delivered'] as const;
export type TrackerStep = (typeof TRACKER_STEPS)[number];

/** Where an order stands on the tracker: the step reached (0-3), or stopped when cancelled or rejected. */
export function trackerPosition(status: SfOrderStatus): { step: number; stopped: boolean } {
  switch (status) {
    case 'submitted':
      return { step: 0, stopped: false };
    case 'received':
      return { step: 1, stopped: false };
    case 'accepted':
    case 'partially_delivered':
      return { step: 2, stopped: false };
    case 'delivered':
    case 'invoiced':
      return { step: 3, stopped: false };
    case 'cancelled':
    case 'rejected':
      return { step: 0, stopped: true };
  }
}

/** 0..1 for a progress bar. */
export const trackerProgress = (status: SfOrderStatus): number => {
  const p = trackerPosition(status);
  return p.stopped ? 0 : p.step / (TRACKER_STEPS.length - 1);
};

const STEP_STATUSES: Record<TrackerStep, SfOrderStatus[]> = {
  sent: ['submitted'],
  received: ['received'],
  preparing: ['accepted', 'partially_delivered'],
  delivered: ['delivered', 'invoiced'],
};

/** When each step was first reached, from the order's status history (null = not yet, or not recorded). */
export function trackerTimes(history: { status: SfOrderStatus; at: Date }[]): (Date | null)[] {
  return TRACKER_STEPS.map((step) => {
    const times = history.filter((h) => STEP_STATUSES[step].includes(h.status)).map((h) => h.at.getTime());
    return times.length ? new Date(Math.min(...times)) : null;
  });
}
