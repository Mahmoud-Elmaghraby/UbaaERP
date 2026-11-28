import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Purchase invoice numbers at posting (pre-go-live gap #73, decided 2026-11-28 — see 07-decisions-log).
 *
 * Until now a purchase invoice took its official number (PI-…) when the draft was created, so deleting a draft left
 * a hole in the series. Like Odoo (a bill is "Draft" until posted, then gets BILL/…), the official number is now
 * allocated by PurchaseInvoicesService.post(), inside the posting transaction; a posted invoice is never deleted
 * (it is voided), so the series has no gaps. A draft carries a temporary reference `DRAFT-000123` from this
 * per-tenant sequence instead — a sequence, not a numbering_sequences row: draft references are not legal numbers,
 * may skip, and need no setup. Drafts that already exist keep the official number they were given.
 */
const migration: TenantMigration = {
  name: '0152_purchase_invoice_draft_numbers',
  async up(db) {
    await sql`CREATE SEQUENCE IF NOT EXISTS purchase_invoice_draft_seq`.execute(db);
  },
};

export default migration;
