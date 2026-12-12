/**
 * Mirror of the Plan feature keys the web app needs to branch on (source of truth:
 * apps/api/src/shared/plans/feature-catalog.ts → FEATURE_KEYS). Only a UX hint via
 * useHasFeature(); the API enforces every feature server-side (PlanFeatureGuard).
 */
export const FEATURE_KEYS = {
  ACCOUNTING: 'accounting',
  SALES_QUOTATIONS: 'sales.quotations',
  SALES_SALES_ORDERS: 'sales.sales_orders',
  SALES_DELIVERIES: 'sales.deliveries',
  PURCHASES_RFQ: 'purchases.rfq',
  PURCHASES_SUPPLIER_QUOTATIONS: 'purchases.supplier_quotations',
  PURCHASES_PURCHASE_ORDERS: 'purchases.purchase_orders',
  PURCHASES_GOODS_RECEIPTS: 'purchases.goods_receipts',
  MULTI_CURRENCY: 'multi_currency',
  /** Activity options — the tenant's own switches (Settings → Modules). */
  SALES_CHANNELS: 'sales.channels',
  SALES_INSTALLMENTS: 'sales.installments',
  SALES_REPS: 'sales.reps',
  /** Migration 0158: reps' vans as warehouses. */
  SALES_VANS: 'sales.vans',
  CHEQUES: 'cheques',
  POS: 'pos',
  INVENTORY_LANDED_COSTS: 'inventory.landed_costs',
  FIXED_ASSETS: 'fixed_assets',
  BUDGETS: 'budgets',
  /** Migration 0160: light fleet. */
  FLEET: 'fleet',
  /** HR & payroll — a plan module of its own. */
  HR: 'hr',
  /** Storefront plan §4.1: the customers' ordering app (integration API). */
  STOREFRONT: 'storefront',
} as const;
