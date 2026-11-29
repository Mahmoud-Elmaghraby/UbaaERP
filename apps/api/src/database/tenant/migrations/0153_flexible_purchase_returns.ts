import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Flexible purchase returns (pre-go-live gap #72, owner's decision 2026-11-29 — see 07-decisions-log).
 *
 * A return used to belong to ONE goods receipt. Like Qoyod / Wafeq, it now belongs to a supplier and the warehouse
 * the goods leave from: the user picks items and quantities, and PurchaseReturnsService spreads each over that
 * supplier's confirmed receipts in that warehouse, newest first (or over one invoice's receipts, when made from the
 * invoice). Each return line still points at the receipt line it returns, so the returnable check, the debit note
 * (invoiced part) and the GRNI value of the uninvoiced part need no change.
 *
 * 1. purchase_returns.supplier_id / warehouse_id (filled from the receipt for existing returns, then NOT NULL);
 *    goods_receipt_id becomes optional — set only when every line comes from that one receipt;
 *    source_purchase_invoice_id records a return made from an invoice.
 * 2. purchase_return_lines.lots: the lots / serials picked for the line (line unit), like delivery lines; empty =
 *    Inventory takes the receipt's own lots first, then FEFO (expired lots included — they may go back).
 * 3. purchase_return_draft_seq: a draft carries `DRAFT-000123`; the official number comes at confirmation, so a
 *    deleted draft leaves no gap (same rule as purchase invoices, 0152).
 */
const migration: TenantMigration = {
  name: '0153_flexible_purchase_returns',
  async up(db) {
    await sql`
      ALTER TABLE purchase_returns
        ADD COLUMN supplier_id UUID REFERENCES suppliers (id) ON DELETE RESTRICT,
        ADD COLUMN warehouse_id UUID REFERENCES warehouses (id) ON DELETE RESTRICT,
        ADD COLUMN source_purchase_invoice_id UUID REFERENCES purchase_invoices (id) ON DELETE SET NULL,
        ALTER COLUMN goods_receipt_id DROP NOT NULL
    `.execute(db);
    await sql`
      UPDATE purchase_returns r SET supplier_id = o.supplier_id, warehouse_id = g.warehouse_id
        FROM goods_receipts g JOIN purchase_orders o ON o.id = g.purchase_order_id
       WHERE g.id = r.goods_receipt_id
    `.execute(db);
    await sql`
      ALTER TABLE purchase_returns
        ALTER COLUMN supplier_id SET NOT NULL,
        ALTER COLUMN warehouse_id SET NOT NULL
    `.execute(db);
    await sql`CREATE INDEX purchase_returns_supplier_id_idx ON purchase_returns (supplier_id)`.execute(db);
    await sql`CREATE INDEX purchase_returns_source_invoice_idx ON purchase_returns (source_purchase_invoice_id)`.execute(db);

    await sql`ALTER TABLE purchase_return_lines ADD COLUMN lots JSONB NOT NULL DEFAULT '[]'::jsonb`.execute(db);

    await sql`CREATE SEQUENCE IF NOT EXISTS purchase_return_draft_seq`.execute(db);
  },
};

export default migration;
