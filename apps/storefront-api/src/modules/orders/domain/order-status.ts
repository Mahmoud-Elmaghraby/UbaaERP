import type { SfOrderStatus } from '@erp-platform/contracts';
import type { SourceOrderState } from '../../connectors/connector';

/**
 * Order status on the storefront side (plan §2.3) and how the source's state maps onto it (plan §4.5). Events can
 * arrive late or out of order (a webhook retried after a newer one), so a status only ever moves forward; cancelled
 * and rejected are final. Pure.
 */
const RANK: Record<SfOrderStatus, number> = {
  submitted: 0,
  received: 1,
  accepted: 2,
  partially_delivered: 3,
  delivered: 4,
  invoiced: 5,
  cancelled: 100,
  rejected: 100,
};

export function statusFromSource(state: SourceOrderState, invoiced: boolean): SfOrderStatus {
  if (state === 'cancelled') return 'cancelled';
  if (invoiced) return 'invoiced';
  switch (state) {
    case 'draft':
      return 'received';
    case 'confirmed':
      return 'accepted';
    case 'partially_delivered':
      return 'partially_delivered';
    case 'fully_delivered':
      return 'delivered';
  }
}

/** The status to move to, or null to keep the current one. */
export function advance(current: SfOrderStatus, incoming: SfOrderStatus): SfOrderStatus | null {
  if (current === 'cancelled' || current === 'rejected') return null;
  if (incoming === 'cancelled' || incoming === 'rejected') {
    // Once invoiced the order is settled in the source; a cancel there arrives as a credit note, not here.
    return current === 'invoiced' ? null : incoming;
  }
  return RANK[incoming] > RANK[current] ? incoming : null;
}

/** Push retries: 30 s, 1 min, 2 min … capped at 1 h; after MAX_PUSH_ATTEMPTS the order is marked failed for staff. */
export const MAX_PUSH_ATTEMPTS = 10;
export function pushBackoffMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}
