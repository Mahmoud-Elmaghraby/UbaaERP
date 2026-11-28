import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * Sales role separation and reps' "own records only" (pre-go-live gaps #57 / #61, user decision 2026-11-28).
 *
 * #57: 'sales.post' let the storekeeper who confirms a delivery also post invoices and take money. It is split by
 * who does the work (Odoo keeps sales, inventory and billing in separate groups; Daftra and Qoyod grant per document):
 *  - sales.orders.confirm     confirm sales orders                                         (rep / sales supervisor)
 *  - sales.deliveries.confirm confirm deliveries out of the warehouse                      (storekeeper)
 *  - sales.invoices.post      post invoices, returns, credit / debit notes, opening balances, channel settlements (accountant)
 *  - sales.payments.post      post and allocate receipts, customer refunds, cheque collect / bounce              (collector)
 * plus sales.deliveries.view: the delivery notes alone (items and quantities), without sales.view's invoices,
 * prices and customer balances.
 *
 * #61: sales.view_all, Odoo's "User: All Documents". A user without it sees only their own sales records: the
 * documents of the sales rep linked to their user, and their rep's customers (SalesScopeInterceptor).
 *
 * Nobody loses access: every role holding 'sales.post' gets the four new posting keys, and every role holding any
 * sales or POS key gets sales.view_all. Only then is 'sales.post' removed.
 */
const POSTING: [string, string][] = [
  ['sales.orders.confirm', 'Confirm sales orders'],
  ['sales.deliveries.confirm', 'Confirm deliveries out of the warehouse'],
  ['sales.invoices.post', 'Post sales invoices, returns, credit notes, opening balances and channel settlements'],
  ['sales.payments.post', 'Post and allocate customer receipts, refunds and cheque collection'],
];
const OTHER: [string, string][] = [
  ['sales.deliveries.view', 'View delivery notes only (no invoices, prices or balances)'],
  ['sales.view_all', 'See every sales record, not only those of the user\'s own sales rep'],
];

const SALES_KEYS = ['sales.view', 'sales.create', 'sales.post', 'sales.cancel', 'sales.reports.view', 'sales.settings.manage', 'pos.use', 'pos.supervise'];

const migration: TenantMigration = {
  name: '0146_sales_role_separation',
  async up(db) {
    for (const [key, description] of [...POSTING, ...OTHER]) {
      await sql`
        INSERT INTO permissions (id, key, description)
        VALUES (gen_random_uuid(), ${key}, ${description})
        ON CONFLICT (key) DO NOTHING
      `.execute(db);
    }
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT DISTINCT rp.role_id, p.id
      FROM role_permissions rp
      JOIN permissions old ON old.id = rp.permission_id AND old.key = 'sales.post'
      CROSS JOIN permissions p
      WHERE p.key IN (${sql.join(POSTING.map(([key]) => key))})
      ON CONFLICT DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT DISTINCT rp.role_id, p.id
      FROM role_permissions rp
      JOIN permissions held ON held.id = rp.permission_id AND held.key IN (${sql.join(SALES_KEYS)})
      CROSS JOIN permissions p
      WHERE p.key = 'sales.view_all'
      ON CONFLICT DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${OWNER_ROLE_ID}::uuid, p.id
      FROM permissions p
      WHERE p.key IN (${sql.join([...POSTING, ...OTHER].map(([key]) => key))})
        AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);
    await sql`DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = 'sales.post')`.execute(db);
    await sql`DELETE FROM permissions WHERE key = 'sales.post'`.execute(db);
  },
};

export default migration;
