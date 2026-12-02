/**
 * Permission keys used by the UI. Mirrors apps/api/src/shared/auth/
 * inventory-permissions.ts (the API is the authority — this only drives
 * what <Can> shows).
 */
export const INV = {
  productsView: 'inventory.products.view',
  productsManage: 'inventory.products.manage',
  costsView: 'inventory.costs.view',
  stockView: 'inventory.stock.view',
  movementsManage: 'inventory.movements.manage',
  transfersManage: 'inventory.transfers.manage',
  transfersApprove: 'inventory.transfers.approve',
  countsManage: 'inventory.counts.manage',
  countsPost: 'inventory.counts.post',
  landedCostsManage: 'inventory.landed_costs.manage',
  reportsView: 'inventory.reports.view',
  settingsManage: 'inventory.settings.manage',
  /** Migration 0158: a rep's own van — load requests, receipt, the van's stock. */
  vanUse: 'inventory.van.use',
  /** Migration 0159: any van's settlement (prepare / count), and approve / void. */
  vanSettlementsManage: 'inventory.van_settlements.manage',
  vanSettlementsApprove: 'inventory.van_settlements.approve',
} as const;

/** Sales and Purchases keys (migration 0117). Mirrors apps/api/src/shared/auth/trade-permissions.ts. */
export const SALES = {
  view: 'sales.view',
  create: 'sales.create',
  /** Migration 0146 split the old 'sales.post' by who does the work (gap #57). */
  ordersConfirm: 'sales.orders.confirm',
  deliveriesConfirm: 'sales.deliveries.confirm',
  invoicesPost: 'sales.invoices.post',
  paymentsPost: 'sales.payments.post',
  deliveriesView: 'sales.deliveries.view',
  /** Without it the server shows only the user's own sales rep's records (gap #61). */
  viewAll: 'sales.view_all',
  cancel: 'sales.cancel',
  reportsView: 'sales.reports.view',
  settingsManage: 'sales.settings.manage',
  posUse: 'pos.use',
  posSupervise: 'pos.supervise',
  /** Migration 0157: reps' commissions. */
  commissionsView: 'sales.commissions.view',
  commissionsManage: 'sales.commissions.manage',
  commissionsApprove: 'sales.commissions.approve',
} as const;

export const PURCH = {
  view: 'purchases.view',
  create: 'purchases.create',
  post: 'purchases.post',
  cancel: 'purchases.cancel',
  reportsView: 'purchases.reports.view',
  settingsManage: 'purchases.settings.manage',
} as const;

/** HR keys (migration 0123). Mirrors apps/api/src/shared/auth/hr-permissions.ts. */
export const HR = {
  employeesView: 'hr.employees.view',
  employeesManage: 'hr.employees.manage',
  salariesView: 'hr.salaries.view',
  salariesManage: 'hr.salaries.manage',
  attendanceView: 'hr.attendance.view',
  attendanceManage: 'hr.attendance.manage',
  leavesView: 'hr.leaves.view',
  leavesManage: 'hr.leaves.manage',
  leavesApprove: 'hr.leaves.approve',
  loansView: 'hr.loans.view',
  loansManage: 'hr.loans.manage',
  loansApprove: 'hr.loans.approve',
  payrollView: 'hr.payroll.view',
  payrollManage: 'hr.payroll.manage',
  payrollApprove: 'hr.payroll.approve',
  payrollPay: 'hr.payroll.pay',
} as const;

export const ANY_HR_PERMISSION: string[] = Object.values(HR);

/** Migrations 0160 / 0161: the fleet (light fleet). */
export const FLEET = {
  view: 'fleet.view',
  manage: 'fleet.manage',
  servicesManage: 'fleet.services.manage',
  /** Migration 0161: a driver records fuel for the vehicle he drives, from his own custody. */
  fuelRecord: 'fleet.fuel.record',
  /** Migration 0163: plan / edit / cancel any trip; a driver takes out and brings back only his own trips. */
  tripsManage: 'fleet.trips.manage',
  tripsDrive: 'fleet.trips.drive',
} as const;
export const ANY_FLEET_PERMISSION: string[] = Object.values(FLEET);

/** Any document action at all — the header area that holds the individual buttons. */
export const SALES_WRITE: string[] = [SALES.create, SALES.ordersConfirm, SALES.deliveriesConfirm, SALES.invoicesPost, SALES.paymentsPost, SALES.cancel];
export const PURCH_WRITE: string[] = [PURCH.create, PURCH.post, PURCH.cancel];
/** Shows the module in the sidebar. */
export const ANY_SALES_PERMISSION: string[] = [SALES.view, SALES.reportsView, SALES.settingsManage, SALES.deliveriesView, SALES.commissionsView, SALES.commissionsManage, SALES.commissionsApprove];
export const ANY_PURCHASES_PERMISSION: string[] = [PURCH.view, PURCH.reportsView, PURCH.settingsManage];

/** Any inventory permission at all — shows the Inventory section in the sidebar. */
export const ANY_INVENTORY_PERMISSION: string[] = Object.values(INV);

/** Any one of these permissions passes (OR), like <Can permission={[...]}>. */
export function hasAny(granted: readonly string[], required: string | readonly string[] | undefined): boolean {
  if (!required) return true;
  const list = typeof required === 'string' ? [required] : required;
  return list.length === 0 || list.some((permission) => granted.includes(permission));
}
