/**
 * Fleet permission keys (migration 0160). One place for the API; the web keeps the same literals in
 * apps/web/src/lib/permissions.ts.
 */
export const FLEET_PERMISSIONS = {
  view: 'fleet.view',
  manage: 'fleet.manage',
  servicesManage: 'fleet.services.manage',
} as const;

export const ANY_FLEET_PERMISSION = Object.values(FLEET_PERMISSIONS);
