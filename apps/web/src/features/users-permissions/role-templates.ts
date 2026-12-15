/**
 * Starting points for a new role (like Wafeq's default roles). Only a template: the keys that
 * don't exist in this tenant are dropped, and the role is edited freely afterwards.
 */
export interface RoleTemplate {
  key: string;
  permissionKeys: string[];
}

const INVENTORY_READ = ['inventory.products.view', 'inventory.stock.view'];
/** The four keys migration 0146 split 'sales.post' into (gap #57). */
const SALES_POSTING = ['sales.orders.confirm', 'sales.deliveries.confirm', 'sales.invoices.post', 'sales.payments.post'];

export const ROLE_TEMPLATES: RoleTemplate[] = [
  { key: 'cashier', permissionKeys: ['pos.use', 'sales.view_all', ...INVENTORY_READ] },
  {
    key: 'storeSupervisor',
    permissionKeys: ['pos.use', 'pos.supervise', 'sales.view', 'sales.view_all', 'sales.create', ...SALES_POSTING, 'sales.override_credit_limit', 'sales.override_limits', 'sales.reports.view', ...INVENTORY_READ, 'inventory.reports.view'],
  },
  // No 'sales.view_all': a rep sees only their own customers and documents (gap #61).
  // 'inventory.van.use' (migration 0158): a rep with a van requests its loads and confirms them.
  { key: 'salesperson', permissionKeys: ['sales.view', 'sales.create', 'sales.orders.confirm', ...INVENTORY_READ, 'inventory.van.use'] },
  // Migration 0158: a van rep sells on the spot from his van, posts the invoice and collects with it; own records only.
  { key: 'vanRep', permissionKeys: ['sales.view', 'sales.create', 'sales.invoices.post', 'sales.payments.post', ...INVENTORY_READ, 'inventory.van.use'] },
  // Receipts and cheques only — no invoice posting (gap #57).
  { key: 'collector', permissionKeys: ['sales.view', 'sales.view_all', 'sales.payments.post'] },
  {
    key: 'storekeeper',
    permissionKeys: [
      ...INVENTORY_READ,
      'sales.deliveries.view',
      'sales.deliveries.confirm',
      'inventory.movements.manage',
      'inventory.transfers.manage',
      // Dispatch and receive need it (gap #112); posting a count stays with the manager: who counts doesn't approve the variance.
      'inventory.transfers.approve',
      'inventory.counts.manage',
      'inventory.reports.view',
    ],
  },
  {
    key: 'purchasing',
    permissionKeys: ['purchases.view', 'purchases.create', 'purchases.post', 'purchases.reports.view', ...INVENTORY_READ, 'inventory.costs.view'],
  },
  {
    key: 'accountant',
    permissionKeys: [
      'accounting.view',
      'accounting.manage',
      'accounting.approve',
      'accounting.periods',
      'treasury.view',
      'treasury.manage',
      'treasury.vouchers.manage',
      'sales.view',
      'sales.view_all',
      'sales.invoices.post',
      'sales.payments.post',
      'sales.reports.view',
      // Migration 0157: prepares and pays the reps' commission sheets (approval stays with the owner / manager).
      'sales.commissions.view',
      'sales.commissions.manage',
      'purchases.view',
      'purchases.post',
      'purchases.reports.view',
      'inventory.reports.view',
      'inventory.costs.view',
    ],
  },
  {
    key: 'viewer',
    permissionKeys: ['sales.view', 'sales.view_all', 'sales.reports.view', 'purchases.view', 'purchases.reports.view', 'treasury.view', ...INVENTORY_READ, 'inventory.reports.view', 'audit_logs.view'],
  },
  { key: 'hrOfficer', permissionKeys: ['hr.employees.view', 'hr.employees.manage', 'hr.salaries.view', 'hr.salaries.manage', 'hr.attendance.view', 'hr.attendance.manage', 'hr.leaves.view', 'hr.leaves.manage', 'hr.leaves.approve', 'hr.loans.view', 'hr.loans.manage', 'hr.payroll.view', 'hr.payroll.manage'] },
  // Everything except running the system itself (users, roles, settings).
  { key: 'manager', permissionKeys: ['*'] },
];

const ADMIN_KEYS = ['users.manage', 'roles.manage', 'settings.manage'];

export function templateKeys(template: RoleTemplate, available: string[]): string[] {
  if (template.permissionKeys.includes('*')) return available.filter((key) => !ADMIN_KEYS.includes(key));
  return template.permissionKeys.filter((key) => available.includes(key));
}
