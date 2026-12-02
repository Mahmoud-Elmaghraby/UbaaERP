import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Light fleet, part 3a — the rented vehicle's rent contract (owner's design 2026-11-30, docs/handover/07-decisions-log.md:
 * "a rent contract driving a recurring entry, draft for review by default … paused and resumed, its amount changed from a
 * given month, ended when the vehicle is returned, switched between draft-for-review and auto-post").
 *
 * Each month's rent is a fleet rent charge (RT-) made by the fleet's own schedule from the contract, posted through the
 * part-2 outbox events ('fleet.cost.posted' / 'fleet.cost.voided', document 'rent_charge'): Dr the rent item's account
 * («إيجارات», 522) on the vehicle's cost centre and branch / Cr accounts payable naming the lessor (a supplier), paid by
 * the normal supplier payment. Accounting's recurring-entry templates are not used: Fleet never writes Accounting's
 * tables (CLAUDE.md §2.6), a manual recurring entry carries no branch, and one template can't express an amount changed
 * from a later month or a pause that must not catch up afterwards. The template's flags live on the contract instead:
 * status active / paused / ended, the planned end date, auto_post (default off = each month waits as a draft).
 *
 *  - vehicle_rent_contracts (VR-): one open (not ended) contract per vehicle; due on the start day every month.
 *  - vehicle_rent_contract_events: the contract's history (amount changes, pauses, resumes, the return, auto-post).
 *  - vehicle_rent_charges (RT-): one per contract and due date, never made twice (a skipped or voided month stays).
 *  - fleet_settings.rent_category_id: the treasury expense item rent uses (default «إيجارات»).
 */
const migration: TenantMigration = {
  name: '0162_fleet_rent',
  async up(db) {
    await sql`ALTER TABLE fleet_settings ADD COLUMN rent_category_id UUID REFERENCES treasury_categories (id) ON DELETE SET NULL`.execute(db);
    await sql`
      UPDATE fleet_settings
      SET rent_category_id = (SELECT id FROM treasury_categories WHERE kind = 'expense' AND name = 'إيجارات' LIMIT 1)
      WHERE id = 1
    `.execute(db);

    await sql`
      CREATE TABLE vehicle_rent_contracts (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE RESTRICT,
        supplier_id UUID NOT NULL REFERENCES suppliers (id),
        branch_id UUID NOT NULL REFERENCES branches (id),
        currency TEXT NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE,
        monthly_amount_minor BIGINT NOT NULL CHECK (monthly_amount_minor > 0),
        auto_post BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
        return_date DATE,
        lessor_reference TEXT,
        category_id UUID REFERENCES treasury_categories (id),
        notes TEXT,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicle_rent_contracts_dates CHECK (end_date IS NULL OR end_date >= start_date),
        CONSTRAINT vehicle_rent_contracts_return CHECK (return_date IS NULL OR return_date >= start_date),
        CONSTRAINT vehicle_rent_contracts_ended CHECK ((status = 'ended') = (return_date IS NOT NULL))
      )
    `.execute(db);
    await sql`CREATE UNIQUE INDEX vehicle_rent_contracts_open_idx ON vehicle_rent_contracts (vehicle_id) WHERE status <> 'ended'`.execute(db);
    await sql`CREATE INDEX vehicle_rent_contracts_supplier_idx ON vehicle_rent_contracts (supplier_id)`.execute(db);

    await sql`
      CREATE TABLE vehicle_rent_contract_events (
        id UUID PRIMARY KEY,
        contract_id UUID NOT NULL REFERENCES vehicle_rent_contracts (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('created', 'amount_changed', 'paused', 'resumed', 'ended', 'auto_post_on', 'auto_post_off')),
        effective_date DATE NOT NULL,
        amount_minor BIGINT CHECK (amount_minor IS NULL OR amount_minor > 0),
        notes TEXT,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicle_rent_contract_events_amount CHECK (kind NOT IN ('created', 'amount_changed') OR amount_minor IS NOT NULL)
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_rent_contract_events_contract_idx ON vehicle_rent_contract_events (contract_id, effective_date)`.execute(db);

    await sql`
      CREATE TABLE vehicle_rent_charges (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        contract_id UUID NOT NULL REFERENCES vehicle_rent_contracts (id) ON DELETE RESTRICT,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE RESTRICT,
        branch_id UUID NOT NULL REFERENCES branches (id),
        supplier_id UUID NOT NULL REFERENCES suppliers (id),
        due_date DATE NOT NULL,
        amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
        currency TEXT NOT NULL,
        category_id UUID REFERENCES treasury_categories (id),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'voided', 'skipped')),
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        posted_by UUID REFERENCES users (id),
        posted_at TIMESTAMPTZ,
        void_date DATE,
        void_reason TEXT,
        voided_by UUID REFERENCES users (id),
        voided_at TIMESTAMPTZ,
        CONSTRAINT vehicle_rent_charges_month UNIQUE (contract_id, due_date)
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_rent_charges_vehicle_idx ON vehicle_rent_charges (vehicle_id, due_date)`.execute(db);
    await sql`CREATE INDEX vehicle_rent_charges_draft_idx ON vehicle_rent_charges (due_date) WHERE status = 'draft'`.execute(db);
  },
};

export default migration;
