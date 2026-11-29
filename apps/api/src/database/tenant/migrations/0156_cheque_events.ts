import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Cheque corrections (pre-go-live gap #46 — owner's decisions 2026-11-29, see 07-decisions-log).
 *
 * A cheque could only move forward: a collection or a clearing done by mistake could not be undone, a bounced
 * received cheque was a dead end, our own issued cheque could not bounce, and the number / bank / due date could not
 * be fixed. Now:
 *  - received: collected → «تراجع عن التحصيل» (back in hand); bounced → «إعادة تقديم» (in hand again, the customer's
 *    debt reduced again); details editable while in hand;
 *  - issued: «ارتد» (the payment no longer counts, the supplier is owed again); cleared → «تراجع عن الصرف»;
 *    details editable while issued.
 *
 * cheque_events is the cheque's history — one row per step, never updated. The treasury movements (a collection
 * puts money in the bank, its undo takes it out) and the party statements (a bounce, a re-presentation) are read from
 * it, so a step that was undone stays visible where it happened. Each step's journal entry is keyed by its event.
 *
 * Existing collected / bounced / cleared cheques get their event from their current status.
 */
const migration: TenantMigration = {
  name: '0156_cheque_events',
  async up(db) {
    await sql`
      CREATE TABLE cheque_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        payment_received_id UUID REFERENCES payments_received(id) ON DELETE CASCADE,
        supplier_payment_id UUID REFERENCES supplier_payments(id) ON DELETE CASCADE,
        action TEXT NOT NULL CHECK (action IN (
          'collected', 'collection_reversed', 'bounced', 'represented', 'cleared', 'clearing_reversed', 'details_changed'
        )),
        event_date DATE NOT NULL,
        treasury_id UUID REFERENCES treasuries(id),
        reason TEXT,
        details JSONB,
        created_by_user_id UUID,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT cheque_events_one_cheque CHECK ((payment_received_id IS NULL) <> (supplier_payment_id IS NULL))
      )
    `.execute(db);
    await sql`CREATE INDEX cheque_events_received_idx ON cheque_events (payment_received_id) WHERE payment_received_id IS NOT NULL`.execute(db);
    await sql`CREATE INDEX cheque_events_issued_idx ON cheque_events (supplier_payment_id) WHERE supplier_payment_id IS NOT NULL`.execute(db);
    await sql`CREATE INDEX cheque_events_treasury_idx ON cheque_events (treasury_id) WHERE treasury_id IS NOT NULL`.execute(db);

    // An issued cheque can bounce: the payment stops counting.
    await sql`ALTER TABLE supplier_payments DROP CONSTRAINT IF EXISTS supplier_payments_status_check`.execute(db);
    await sql`
      ALTER TABLE supplier_payments
        ADD CONSTRAINT supplier_payments_status_check CHECK (status IN ('draft', 'posted', 'cancelled', 'voided', 'bounced'))
    `.execute(db);
    await sql`ALTER TABLE supplier_payments DROP CONSTRAINT IF EXISTS supplier_payments_cheque_status_check`.execute(db);
    await sql`
      ALTER TABLE supplier_payments
        ADD CONSTRAINT supplier_payments_cheque_status_check CHECK (cheque_status IN ('issued', 'cleared', 'bounced'))
    `.execute(db);

    await sql`
      INSERT INTO cheque_events (payment_received_id, action, event_date, treasury_id, created_at)
      SELECT id, cheque_status, COALESCE(cheque_status_date, payment_date, created_at::date),
             CASE WHEN cheque_status = 'collected' THEN treasury_id END, updated_at
        FROM payments_received
       WHERE payment_method = 'check' AND cheque_status IN ('collected', 'bounced')
    `.execute(db);
    await sql`
      INSERT INTO cheque_events (supplier_payment_id, action, event_date, treasury_id, created_at)
      SELECT id, 'cleared', COALESCE(cheque_status_date, payment_date, created_at::date), treasury_id, updated_at
        FROM supplier_payments
       WHERE cheque_status = 'cleared'
    `.execute(db);
  },
};

export default migration;
