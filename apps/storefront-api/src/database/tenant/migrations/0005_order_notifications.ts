import { sql } from 'kysely';
import type { StorefrontTenantMigration } from '../migration.types';

/**
 * Order-status push notifications (tier A3), through Expo Push.
 * - notification_outbox: written in the same transaction as the status change, so a crash or an Expo outage never
 *   loses a notification; a worker sends it and retries with back-off (the same outbox idea as CLAUDE.md §2.7).
 * - push_tickets: Expo's ids for accepted messages, checked later for receipts that say a device is gone, so its
 *   token is dropped.
 * The device tokens themselves live on customer_sessions.push_token (0001): one per signed-in phone.
 */
const migration: StorefrontTenantMigration = {
  name: '0005_order_notifications.ts',
  async up(db) {
    await sql`
      CREATE TABLE notification_outbox (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        done_at TIMESTAMPTZ
      );
      CREATE INDEX notification_outbox_due_idx ON notification_outbox (next_attempt_at) WHERE state = 'pending';

      CREATE TABLE push_tickets (
        ticket_id TEXT PRIMARY KEY,
        push_token TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX push_tickets_created_idx ON push_tickets (created_at);
      CREATE INDEX customer_sessions_push_token_idx ON customer_sessions (push_token) WHERE push_token IS NOT NULL;
    `.execute(db);
  },
};

export default migration;
