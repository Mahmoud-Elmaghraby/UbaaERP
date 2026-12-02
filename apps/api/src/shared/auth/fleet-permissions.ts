/**
 * Fleet permission keys (migrations 0160, 0161). One place for the API; the web keeps the same literals in
 * apps/web/src/lib/permissions.ts.
 */
export const FLEET_PERMISSIONS = {
  view: 'fleet.view',
  manage: 'fleet.manage',
  servicesManage: 'fleet.services.manage',
  /** Migration 0161: a driver records fuel for the vehicle he drives, from his own custody. */
  fuelRecord: 'fleet.fuel.record',
  /** Migration 0163: plan, edit and cancel any trip, attach delivery notes. */
  tripsManage: 'fleet.trips.manage',
  /** Migration 0163: a driver takes out, marks and brings back only the trips he drives. */
  tripsDrive: 'fleet.trips.drive',
} as const;

export const ANY_FLEET_PERMISSION = Object.values(FLEET_PERMISSIONS);
