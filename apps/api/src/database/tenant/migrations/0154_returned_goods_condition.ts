import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Damaged / expired returned goods (pre-go-live gap #88, owner's decision 2026-11-29 — see 07-decisions-log).
 *
 * Customer returns always went back into sellable stock. Now each sales return line says the goods' condition —
 * 'sellable', 'damaged' or 'expired' — and what happens to them:
 *  - 'restock'    — back into the warehouse's DEFAULT location (sellable goods only);
 *  - 'quarantine' — into the warehouse's «تالف ومنتهي» location (code DAMAGED, created by Inventory when first
 *                   needed): still stock at its cost, never sold from (sales and POS take from DEFAULT only), until
 *                   written off by a stock adjustment or sent back to the supplier;
 *  - 'write_off'  — in and straight out again: the cost goes to the loss account of the matching stock-adjustment
 *                   reason («تالف / هالك» / «منتهي الصلاحية», else the default adjustment account).
 * Like Odoo (a return can land in another internal location, scrap is its own step) and Zoho / Qoyod (credit-only
 * items that never re-enter stock) — the user picks per line.
 *
 * purchase_returns.source_location: a purchase return takes its goods from the warehouse's sellable stock
 * ('stock', DEFAULT location) or from its damaged location ('damaged') — expired goods going back to the maker.
 */
const migration: TenantMigration = {
  name: '0154_returned_goods_condition',
  async up(db) {
    await sql`
      ALTER TABLE sales_return_lines
        ADD COLUMN condition TEXT NOT NULL DEFAULT 'sellable' CHECK (condition IN ('sellable', 'damaged', 'expired')),
        ADD COLUMN disposition TEXT NOT NULL DEFAULT 'restock' CHECK (disposition IN ('restock', 'quarantine', 'write_off')),
        ADD CONSTRAINT sales_return_lines_condition_disposition CHECK (
          (condition = 'sellable' AND disposition = 'restock')
          OR (condition IN ('damaged', 'expired') AND disposition IN ('quarantine', 'write_off'))
        )
    `.execute(db);
    await sql`
      ALTER TABLE purchase_returns
        ADD COLUMN source_location TEXT NOT NULL DEFAULT 'stock' CHECK (source_location IN ('stock', 'damaged'))
    `.execute(db);
  },
};

export default migration;
