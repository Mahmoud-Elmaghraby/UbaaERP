import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * Light fleet, part 2 — the money side (owner's design 2026-11-30, docs/handover/07-decisions-log.md).
 *
 * Fleet costs are fleet documents with their own outbox events (`fleet.cost.posted` / `fleet.cost.voided`) that
 * Accounting listens to; every expense line carries the vehicle's cost centre.
 *
 *  - Accounts (owner's pick 2026-11-30): 5296 fuel, 5297 vehicle maintenance, 5298 vehicle licences and insurance
 *    under the operating expenses (52), each with a treasury expense item of the same name. `fleet_settings`
 *    holds which item each kind of cost uses (changeable).
 *  - vehicle_fuel_logs (FL-): litres, amount, odometer (joins the odometer log, source 'fuel'), station, driver.
 *    Paid from a treasury (default: the driver's custody) → posted at once: Dr fuel / Cr the treasury; or on
 *    account at a station (a supplier) → nothing is posted until the station's bill.
 *  - fleet_station_bills (SB-): the station's monthly bill groups unbilled on-account fill-ups of one station,
 *    carries the station's own invoice number, and on posting: Dr fuel per vehicle cost centre / Cr payables
 *    naming the supplier (so the station's statement and payments work as for any supplier).
 *  - vehicle_services (maintenance) and vehicle_documents (renewals) gain how they were paid: none / a treasury /
 *    a supplier on account. A renewal's cost is entered with the renewal.
 *  - Permission fleet.fuel.record: a driver records fuel for the vehicle he drives, from his own custody.
 */
const ACCOUNTS = [
  { code: '5296', name: 'وقود ومحروقات السيارات', column: 'fuel_category_id' },
  { code: '5297', name: 'صيانة وإصلاح السيارات', column: 'maintenance_category_id' },
  { code: '5298', name: 'رخص وتأمين السيارات', column: 'licence_category_id' },
] as const;

const migration: TenantMigration = {
  name: '0161_fleet_costs',
  async up(db) {
    for (const account of ACCOUNTS) {
      await sql`
        INSERT INTO chart_of_accounts (id, code, name, account_type, normal_balance, parent_id, is_group)
        SELECT gen_random_uuid(), ${account.code}, ${account.name}, 'expense', 'debit',
               (SELECT id FROM chart_of_accounts WHERE code = '52'), FALSE
        WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE code = ${account.code})
          AND EXISTS (SELECT 1 FROM chart_of_accounts WHERE code = '52')
      `.execute(db);
      await sql`
        INSERT INTO treasury_categories (id, kind, name, chart_of_account_id)
        VALUES (gen_random_uuid(), 'expense', ${account.name},
                (SELECT id FROM chart_of_accounts WHERE code = ${account.code} AND is_group = FALSE))
        ON CONFLICT (kind, name) DO NOTHING
      `.execute(db);
    }

    await sql`
      CREATE TABLE fleet_settings (
        id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        fuel_category_id UUID REFERENCES treasury_categories (id) ON DELETE SET NULL,
        maintenance_category_id UUID REFERENCES treasury_categories (id) ON DELETE SET NULL,
        licence_category_id UUID REFERENCES treasury_categories (id) ON DELETE SET NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`
      INSERT INTO fleet_settings (id, fuel_category_id, maintenance_category_id, licence_category_id)
      VALUES (
        1,
        (SELECT id FROM treasury_categories WHERE kind = 'expense' AND name = ${ACCOUNTS[0].name}),
        (SELECT id FROM treasury_categories WHERE kind = 'expense' AND name = ${ACCOUNTS[1].name}),
        (SELECT id FROM treasury_categories WHERE kind = 'expense' AND name = ${ACCOUNTS[2].name})
      )
    `.execute(db);

    await sql`
      CREATE TABLE fleet_station_bills (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        supplier_id UUID NOT NULL REFERENCES suppliers (id),
        branch_id UUID NOT NULL REFERENCES branches (id),
        bill_date DATE NOT NULL,
        period_from DATE NOT NULL,
        period_to DATE NOT NULL,
        supplier_invoice_number TEXT,
        currency TEXT NOT NULL,
        total_minor BIGINT NOT NULL CHECK (total_minor > 0),
        category_id UUID REFERENCES treasury_categories (id),
        -- What the bill was made of (kept after a void frees the fill-ups for a corrected bill).
        fuel_log_ids UUID[] NOT NULL,
        status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
        notes TEXT,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        void_date DATE,
        void_reason TEXT,
        voided_by UUID REFERENCES users (id),
        voided_at TIMESTAMPTZ,
        CONSTRAINT fleet_station_bills_period CHECK (period_to >= period_from)
      )
    `.execute(db);
    await sql`CREATE INDEX fleet_station_bills_supplier_idx ON fleet_station_bills (supplier_id, bill_date)`.execute(db);

    await sql`
      CREATE TABLE vehicle_fuel_logs (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE RESTRICT,
        branch_id UUID NOT NULL REFERENCES branches (id),
        fuel_date DATE NOT NULL,
        liters NUMERIC(10, 2) NOT NULL CHECK (liters > 0),
        amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
        currency TEXT NOT NULL,
        odometer NUMERIC(12, 1) CHECK (odometer IS NULL OR odometer >= 0),
        station_name TEXT,
        driver_employee_id UUID REFERENCES employees (id),
        driver_name TEXT,
        payment_method TEXT NOT NULL CHECK (payment_method IN ('treasury', 'account')),
        treasury_id UUID REFERENCES treasuries (id),
        supplier_id UUID REFERENCES suppliers (id),
        category_id UUID REFERENCES treasury_categories (id),
        station_bill_id UUID REFERENCES fleet_station_bills (id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
        notes TEXT,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        void_date DATE,
        void_reason TEXT,
        voided_by UUID REFERENCES users (id),
        voided_at TIMESTAMPTZ,
        CONSTRAINT vehicle_fuel_logs_payment CHECK (
          (payment_method = 'treasury' AND treasury_id IS NOT NULL AND supplier_id IS NULL)
          OR (payment_method = 'account' AND supplier_id IS NOT NULL AND treasury_id IS NULL)
        ),
        CONSTRAINT vehicle_fuel_logs_bill_on_account CHECK (station_bill_id IS NULL OR payment_method = 'account')
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_fuel_logs_vehicle_idx ON vehicle_fuel_logs (vehicle_id, fuel_date)`.execute(db);
    await sql`CREATE INDEX vehicle_fuel_logs_treasury_idx ON vehicle_fuel_logs (treasury_id) WHERE treasury_id IS NOT NULL`.execute(db);
    await sql`
      CREATE INDEX vehicle_fuel_logs_unbilled_idx ON vehicle_fuel_logs (supplier_id, fuel_date)
      WHERE payment_method = 'account' AND station_bill_id IS NULL AND status = 'posted'
    `.execute(db);
    await sql`CREATE INDEX vehicle_fuel_logs_bill_idx ON vehicle_fuel_logs (station_bill_id) WHERE station_bill_id IS NOT NULL`.execute(db);

    // Maintenance: how it was paid. 'supplier' = on the account of the record's supplier (the workshop).
    await sql`
      ALTER TABLE vehicle_services
        ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'none' CHECK (payment_method IN ('none', 'treasury', 'supplier')),
        ADD COLUMN treasury_id UUID REFERENCES treasuries (id),
        ADD COLUMN category_id UUID REFERENCES treasury_categories (id),
        ADD COLUMN void_date DATE,
        ADD CONSTRAINT vehicle_services_payment CHECK (
          (payment_method = 'none' AND treasury_id IS NULL)
          OR (payment_method = 'treasury' AND treasury_id IS NOT NULL)
          OR (payment_method = 'supplier' AND supplier_id IS NOT NULL AND treasury_id IS NULL)
        )
    `.execute(db);
    await sql`CREATE INDEX vehicle_services_treasury_idx ON vehicle_services (treasury_id) WHERE treasury_id IS NOT NULL`.execute(db);

    // Renewals: what the renewal cost and how it was paid; its payment is voided on its own (the row stays).
    await sql`
      ALTER TABLE vehicle_documents
        ADD COLUMN cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
        ADD COLUMN currency TEXT,
        ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'none' CHECK (payment_method IN ('none', 'treasury', 'supplier')),
        ADD COLUMN treasury_id UUID REFERENCES treasuries (id),
        ADD COLUMN supplier_id UUID REFERENCES suppliers (id),
        ADD COLUMN category_id UUID REFERENCES treasury_categories (id),
        ADD COLUMN branch_id UUID REFERENCES branches (id),
        ADD COLUMN paid_date DATE,
        ADD COLUMN payment_void_date DATE,
        ADD COLUMN payment_void_reason TEXT,
        ADD COLUMN payment_voided_by UUID REFERENCES users (id),
        ADD COLUMN payment_voided_at TIMESTAMPTZ,
        ADD CONSTRAINT vehicle_documents_payment CHECK (
          (payment_method = 'none' AND treasury_id IS NULL AND supplier_id IS NULL)
          OR (payment_method = 'treasury' AND treasury_id IS NOT NULL AND supplier_id IS NULL AND cost_minor > 0 AND paid_date IS NOT NULL)
          OR (payment_method = 'supplier' AND supplier_id IS NOT NULL AND treasury_id IS NULL AND cost_minor > 0 AND paid_date IS NOT NULL)
        )
    `.execute(db);
    await sql`CREATE INDEX vehicle_documents_treasury_idx ON vehicle_documents (treasury_id) WHERE treasury_id IS NOT NULL`.execute(db);

    await sql`
      UPDATE permissions SET description = 'Record and void maintenance, fuel, station bills and odometer readings'
      WHERE key = 'fleet.services.manage'
    `.execute(db);
    await sql`
      INSERT INTO permissions (id, key, description) VALUES
        (gen_random_uuid(), 'fleet.fuel.record', 'Record fuel for the vehicle one drives, paid from one''s own custody')
      ON CONFLICT (key) DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${OWNER_ROLE_ID}::uuid, p.id FROM permissions p
      WHERE p.key = 'fleet.fuel.record' AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);
  },
};

export default migration;
