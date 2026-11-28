import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Purchase discounts (pre-go-live gap #71, user decision 2026-11-28: on the purchase order AND the purchase invoice,
 * line and document level, percentage or fixed — like Odoo / Daftra; plus the early-payment discount on a supplier
 * payment, like the customer side of 0135).
 *
 * 1. purchase_orders / purchase_order_lines, purchase_invoices / purchase_invoice_lines: the same three columns and
 *    consistency CHECK as sales orders (0062) — discount_type ('percentage' | 'fixed' | NULL), discount_percentage
 *    (0–100), discount_fixed_amount (minor units). The headers gain `currency` (from their lines) so a document-level
 *    fixed discount is a Money value. A trade discount lowers the goods' cost (IAS 2 / EAS 2): an invoice line's
 *    net_amount stays the amount after both discounts (the document one spread over the lines), so taxes, stored
 *    totals, stock cost, GRNI and price differences need no new logic. A goods receipt's default unit cost is its
 *    order line's net unit cost.
 * 2. supplier_payment_allocations.settlement_discount_amount: the part of an allocation that is an early-payment
 *    discount, not cash (allocated_amount = cash + discount, so every "paid on this invoice" sum stays right);
 *    supplier_payments.settlement_discount_amount is their total. Posted Dr payables / Cr «خصم مكتسب»
 *    (accounting_settings.purchase_allowances_account_id, 0143) — filled from the template's code 53 where 0143 left it
 *    empty (settings created after it), and defaulted for new settings too.
 */
function discountColumns(table: string, header: boolean) {
  return sql.raw(`
    ALTER TABLE ${table}
      ${header ? 'ADD COLUMN currency TEXT,' : ''}
      ADD COLUMN discount_type TEXT CHECK (discount_type IN ('percentage', 'fixed')),
      ADD COLUMN discount_percentage NUMERIC(6,3),
      ADD COLUMN discount_fixed_amount BIGINT,
      ADD CONSTRAINT ${table}_discount_consistency CHECK (
        (discount_type IS NULL AND discount_percentage IS NULL AND discount_fixed_amount IS NULL)
        OR (discount_type = 'percentage' AND discount_percentage IS NOT NULL AND discount_fixed_amount IS NULL
            AND discount_percentage >= 0 AND discount_percentage <= 100)
        OR (discount_type = 'fixed' AND discount_fixed_amount IS NOT NULL AND discount_percentage IS NULL
            AND discount_fixed_amount >= 0)
      )
      ${header ? `, ADD CONSTRAINT ${table}_discount_fixed_requires_currency CHECK (discount_fixed_amount IS NULL OR currency IS NOT NULL)` : ''}
  `);
}

const migration: TenantMigration = {
  name: '0151_purchase_discounts',
  async up(db) {
    await discountColumns('purchase_orders', true).execute(db);
    await discountColumns('purchase_order_lines', false).execute(db);
    await discountColumns('purchase_invoices', true).execute(db);
    await discountColumns('purchase_invoice_lines', false).execute(db);

    // The header currency of existing documents, from their lines.
    await sql`
      UPDATE purchase_orders o SET currency = (SELECT MIN(l.unit_price_currency) FROM purchase_order_lines l WHERE l.purchase_order_id = o.id)
    `.execute(db);
    await sql`
      UPDATE purchase_invoices i SET currency = (SELECT MIN(l.unit_price_currency) FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = i.id)
    `.execute(db);

    await sql`
      ALTER TABLE supplier_payments ADD COLUMN settlement_discount_amount BIGINT NOT NULL DEFAULT 0
    `.execute(db);
    // 0143 defaulted «خصم مكتسب» (code 53) only where accounting settings already existed; settings created later
    // were left without it. The supplier settlement discount posts there too: fill it where still empty.
    await sql`
      UPDATE accounting_settings
         SET purchase_allowances_account_id = (SELECT id FROM chart_of_accounts WHERE code = '53' AND is_group = FALSE)
       WHERE purchase_allowances_account_id IS NULL
    `.execute(db);
    await sql`
      ALTER TABLE supplier_payment_allocations
        ADD COLUMN settlement_discount_amount BIGINT NOT NULL DEFAULT 0,
        ADD CONSTRAINT supplier_payment_allocations_settlement_discount_range
          CHECK (settlement_discount_amount >= 0 AND settlement_discount_amount <= allocated_amount_amount)
    `.execute(db);
  },
};

export default migration;
