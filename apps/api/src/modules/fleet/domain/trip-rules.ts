/**
 * Light fleet, part 3b (migration 0163): the trip's life cycle and the delivery-note rules. Pure — no database.
 *
 *   planned ──out──▶ out ──return──▶ returned
 *      └──cancel──▶ cancelled
 *
 * Delivery notes are loaded and unloaded while the trip is planned; each is marked while the trip is out (or corrected
 * after it came back, but never back to pending). A trip comes back only when every note is delivered or returned.
 */
export type TripStatus = 'planned' | 'out' | 'returned' | 'cancelled';
export type TripDeliveryResult = 'pending' | 'delivered' | 'returned';
export type TripAction = 'edit' | 'notes' | 'out' | 'return' | 'cancel' | 'load' | 'mark';

const ALLOWED: Record<TripAction, readonly TripStatus[]> = {
  edit: ['planned'],
  notes: ['planned', 'out', 'returned'],
  out: ['planned'],
  return: ['out'],
  cancel: ['planned'],
  load: ['planned'],
  mark: ['out', 'returned'],
};

export function tripAllows(status: TripStatus, action: TripAction): boolean {
  return ALLOWED[action].includes(status);
}

export const TRIP_STATUS_AR: Record<TripStatus, string> = {
  planned: 'مخططة',
  out: 'برة',
  returned: 'رجعت',
  cancelled: 'ملغية',
};

/** A result may be set back to pending only while the trip is still out. */
export function markAllowed(status: TripStatus, result: TripDeliveryResult): boolean {
  if (!tripAllows(status, 'mark')) return false;
  return !(status === 'returned' && result === 'pending');
}

/**
 * Whether a delivery note already sits on another live trip: one planned or out, or one that came back with the note
 * delivered. A note that came back (returned) or was on a cancelled trip may go out again.
 */
export function blockingTrip<T extends { tripStatus: TripStatus; result: TripDeliveryResult }>(rows: T[]): T | undefined {
  return rows.find((r) => r.tripStatus === 'planned' || r.tripStatus === 'out' || (r.tripStatus === 'returned' && r.result === 'delivered'));
}

/** km driven on the trip, when both readings are known. */
export function tripDistance(odometerOut: number | null, odometerIn: number | null): number | null {
  if (odometerOut === null || odometerIn === null) return null;
  return Math.round((odometerIn - odometerOut) * 10) / 10;
}

/** The results after applying the marks given with a return; how many are still pending. */
export function pendingAfter(
  current: { deliveryId: string; result: TripDeliveryResult }[],
  marks: { deliveryId: string; result: TripDeliveryResult }[],
): number {
  const byId = new Map(current.map((c) => [c.deliveryId, c.result]));
  for (const mark of marks) if (byId.has(mark.deliveryId)) byId.set(mark.deliveryId, mark.result);
  return [...byId.values()].filter((r) => r === 'pending').length;
}
