/**
 * Sales and Purchases permission keys (migration 0117 replaced the single coarse 'sales.manage' and
 * 'purchases.manage'). Split the way Qoyod and Wafeq split document work: who may look, who may
 * prepare drafts, who may post (the step that moves stock, money or the ledger), who may cancel or
 * delete, who sees reports, and who changes the module's set-up. POS selling is its own key so a
 * cashier needs nothing else. One place for the API; the web keeps the same literals in
 * apps/web/src/lib/permissions.ts.
 */
export const SALES_PERMISSIONS = {
  view: 'sales.view',
  create: 'sales.create',
  /** Migration 0146 split the old 'sales.post' by who does the work (gap #57). */
  ordersConfirm: 'sales.orders.confirm',
  deliveriesConfirm: 'sales.deliveries.confirm',
  invoicesPost: 'sales.invoices.post',
  paymentsPost: 'sales.payments.post',
  /** Delivery notes only — a storekeeper without sales.view's invoices, prices and balances. */
  deliveriesView: 'sales.deliveries.view',
  /** Odoo's "All Documents": without it a user sees only their own sales rep's records (gap #61). */
  viewAll: 'sales.view_all',
  cancel: 'sales.cancel',
  reportsView: 'sales.reports.view',
  settingsManage: 'sales.settings.manage',
  posUse: 'pos.use',
  posSupervise: 'pos.supervise',
  overrideCreditLimit: 'sales.override_credit_limit',
  /** Migration 0157: reps' commissions. */
  commissionsView: 'sales.commissions.view',
  commissionsManage: 'sales.commissions.manage',
  commissionsApprove: 'sales.commissions.approve',
} as const;

export const PURCHASES_PERMISSIONS = {
  view: 'purchases.view',
  create: 'purchases.create',
  post: 'purchases.post',
  cancel: 'purchases.cancel',
  reportsView: 'purchases.reports.view',
  settingsManage: 'purchases.settings.manage',
  approve: 'purchases.approve',
} as const;
