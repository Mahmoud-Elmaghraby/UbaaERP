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
} as const;

export const ANY_FLEET_PERMISSION = Object.values(FLEET_PERMISSIONS);
