import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * Light fleet, part 1 — the vehicle file (owner's design 2026-11-30, docs/handover/07-decisions-log.md).
 *
 * Benchmark: Odoo Fleet keeps a vehicle file (plate, driver, assignment date), contracts with an end-date
 * alert, a services log with the odometer and an odometer log; Qoyod / Wafeq treat a vehicle as a fixed asset
 * plus a cost centre. Here the vehicle file joins both: every vehicle gets its own cost centre (every later
 * fleet cost carries it), may link the fixed asset it is (owned) and the van warehouse it is (a rep's van).
 *
 *  - vehicles: the file. cost_center_id is created with the vehicle (code = the vehicle's code).
 *    warehouse_id: the van warehouse this vehicle is (at most one vehicle per van). The driver is his own
 *    employee and is often not the rep (owner): the rep stays linked to the van warehouse as before.
 *  - vehicle_drivers: driver history (one open row per vehicle = the current driver). A driver is an employee
 *    when HR is used, else just a name.
 *  - vehicle_documents: renewals (traffic licence, insurance, inspection, driver's licence…) with an expiry and
 *    remind-before days. Renewing adds a new row and marks the old one superseded (renewed_by_id).
 *  - vehicle_odometer_readings: the odometer log (manual or from a service); readings never go backwards.
 *  - vehicle_service_types / vehicle_service_plans: maintenance every X km and / or every Y months per vehicle.
 *  - vehicle_services (MS-) + vehicle_service_items: the maintenance log. Amounts are recorded here; how they
 *    are paid (treasury / supplier on account) comes with part 2.
 *  - Permissions: fleet.view, fleet.manage (the file, renewals, plans), fleet.services.manage (the log).
 *  - The 'fleet' activity switch starts off.
 */
const migration: TenantMigration = {
  name: '0160_fleet_vehicles',
  async up(db) {
    await sql`
      CREATE TABLE vehicles (
        id UUID PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        plate_number TEXT NOT NULL UNIQUE,
        vehicle_type TEXT NOT NULL DEFAULT 'van'
          CHECK (vehicle_type IN ('van', 'pickup', 'truck', 'car', 'motorcycle', 'other')),
        make TEXT,
        model TEXT,
        model_year INTEGER CHECK (model_year IS NULL OR model_year BETWEEN 1950 AND 2100),
        color TEXT,
        chassis_number TEXT,
        engine_number TEXT,
        fuel_type TEXT NOT NULL DEFAULT 'petrol' CHECK (fuel_type IN ('petrol', 'diesel', 'gas', 'electric', 'other')),
        tank_capacity_liters NUMERIC(10, 2) CHECK (tank_capacity_liters IS NULL OR tank_capacity_liters > 0),
        branch_id UUID NOT NULL REFERENCES branches (id),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'in_workshop', 'out_of_service', 'retired')),
        ownership TEXT NOT NULL DEFAULT 'owned' CHECK (ownership IN ('owned', 'rented')),
        fixed_asset_id UUID REFERENCES fixed_assets (id) ON DELETE SET NULL,
        warehouse_id UUID REFERENCES warehouses (id) ON DELETE SET NULL,
        cost_center_id UUID NOT NULL REFERENCES cost_centers (id),
        acquisition_date DATE,
        odometer NUMERIC(12, 1) NOT NULL DEFAULT 0 CHECK (odometer >= 0),
        odometer_date DATE,
        notes TEXT,
        custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicles_asset_owned_only CHECK (fixed_asset_id IS NULL OR ownership = 'owned')
      )
    `.execute(db);
    await sql`CREATE UNIQUE INDEX vehicles_warehouse_idx ON vehicles (warehouse_id) WHERE warehouse_id IS NOT NULL`.execute(db);
    await sql`CREATE UNIQUE INDEX vehicles_fixed_asset_idx ON vehicles (fixed_asset_id) WHERE fixed_asset_id IS NOT NULL`.execute(db);
    await sql`CREATE INDEX vehicles_branch_idx ON vehicles (branch_id)`.execute(db);

    await sql`
      CREATE TABLE vehicle_drivers (
        id UUID PRIMARY KEY,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE CASCADE,
        employee_id UUID REFERENCES employees (id),
        driver_name TEXT NOT NULL,
        from_date DATE NOT NULL,
        to_date DATE,
        notes TEXT,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicle_drivers_dates CHECK (to_date IS NULL OR to_date >= from_date)
      )
    `.execute(db);
    await sql`CREATE UNIQUE INDEX vehicle_drivers_current_idx ON vehicle_drivers (vehicle_id) WHERE to_date IS NULL`.execute(db);
    await sql`CREATE INDEX vehicle_drivers_employee_idx ON vehicle_drivers (employee_id) WHERE employee_id IS NOT NULL`.execute(db);

    await sql`
      CREATE TABLE vehicle_documents (
        id UUID PRIMARY KEY,
        vehicle_id UUID REFERENCES vehicles (id) ON DELETE CASCADE,
        employee_id UUID REFERENCES employees (id),
        holder_name TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('traffic_licence', 'insurance', 'inspection', 'driver_licence', 'other')),
        title TEXT,
        document_number TEXT,
        issuer TEXT,
        start_date DATE,
        expiry_date DATE NOT NULL,
        remind_days INTEGER NOT NULL DEFAULT 30 CHECK (remind_days BETWEEN 0 AND 365),
        notes TEXT,
        renewed_by_id UUID REFERENCES vehicle_documents (id) ON DELETE SET NULL,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicle_documents_owner CHECK (vehicle_id IS NOT NULL OR employee_id IS NOT NULL OR holder_name IS NOT NULL),
        CONSTRAINT vehicle_documents_dates CHECK (start_date IS NULL OR expiry_date >= start_date),
        CONSTRAINT vehicle_documents_other_title CHECK (kind <> 'other' OR title IS NOT NULL)
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_documents_vehicle_idx ON vehicle_documents (vehicle_id)`.execute(db);
    await sql`CREATE INDEX vehicle_documents_current_expiry_idx ON vehicle_documents (expiry_date) WHERE renewed_by_id IS NULL`.execute(db);

    await sql`
      CREATE TABLE vehicle_odometer_readings (
        id UUID PRIMARY KEY,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE CASCADE,
        reading_date DATE NOT NULL,
        reading NUMERIC(12, 1) NOT NULL CHECK (reading >= 0),
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'service', 'fuel', 'trip')),
        source_id UUID,
        notes TEXT,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_odometer_vehicle_idx ON vehicle_odometer_readings (vehicle_id, reading_date)`.execute(db);
    await sql`CREATE INDEX vehicle_odometer_source_idx ON vehicle_odometer_readings (source_id) WHERE source_id IS NOT NULL`.execute(db);

    await sql`
      CREATE TABLE vehicle_service_types (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        interval_km INTEGER CHECK (interval_km IS NULL OR interval_km > 0),
        interval_months INTEGER CHECK (interval_months IS NULL OR interval_months BETWEEN 1 AND 120),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);

    await sql`
      CREATE TABLE vehicle_service_plans (
        id UUID PRIMARY KEY,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE CASCADE,
        service_type_id UUID NOT NULL REFERENCES vehicle_service_types (id) ON DELETE RESTRICT,
        interval_km INTEGER CHECK (interval_km IS NULL OR interval_km > 0),
        interval_months INTEGER CHECK (interval_months IS NULL OR interval_months BETWEEN 1 AND 120),
        remind_km INTEGER NOT NULL DEFAULT 500 CHECK (remind_km >= 0),
        remind_days INTEGER NOT NULL DEFAULT 14 CHECK (remind_days BETWEEN 0 AND 365),
        baseline_date DATE,
        baseline_odometer NUMERIC(12, 1) CHECK (baseline_odometer IS NULL OR baseline_odometer >= 0),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicle_service_plans_unique UNIQUE (vehicle_id, service_type_id),
        CONSTRAINT vehicle_service_plans_interval CHECK (interval_km IS NOT NULL OR interval_months IS NOT NULL)
      )
    `.execute(db);

    await sql`
      CREATE TABLE vehicle_services (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE RESTRICT,
        branch_id UUID REFERENCES branches (id),
        service_date DATE NOT NULL,
        odometer NUMERIC(12, 1) CHECK (odometer IS NULL OR odometer >= 0),
        vendor_name TEXT,
        supplier_id UUID REFERENCES suppliers (id),
        currency TEXT NOT NULL,
        total_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
        status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'voided')),
        notes TEXT,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        void_reason TEXT,
        voided_by UUID REFERENCES users (id),
        voided_at TIMESTAMPTZ
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_services_vehicle_idx ON vehicle_services (vehicle_id, service_date)`.execute(db);

    await sql`
      CREATE TABLE vehicle_service_items (
        id UUID PRIMARY KEY,
        service_id UUID NOT NULL REFERENCES vehicle_services (id) ON DELETE CASCADE,
        service_type_id UUID REFERENCES vehicle_service_types (id) ON DELETE RESTRICT,
        description TEXT,
        amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
        CONSTRAINT vehicle_service_items_what CHECK (service_type_id IS NOT NULL OR description IS NOT NULL)
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_service_items_service_idx ON vehicle_service_items (service_id)`.execute(db);
    await sql`CREATE INDEX vehicle_service_items_type_idx ON vehicle_service_items (service_type_id) WHERE service_type_id IS NOT NULL`.execute(db);

    // A few common service types to start from (editable, can be switched off).
    await sql`
      INSERT INTO vehicle_service_types (id, name, interval_km, interval_months) VALUES
        (gen_random_uuid(), 'تغيير زيت وفلتر', 5000, 3),
        (gen_random_uuid(), 'فلتر هواء', 15000, 12),
        (gen_random_uuid(), 'تيل فرامل', 20000, NULL),
        (gen_random_uuid(), 'كاوتش', 40000, NULL),
        (gen_random_uuid(), 'بطارية', NULL, 24),
        (gen_random_uuid(), 'صيانة دورية شاملة', 10000, 6)
      ON CONFLICT (name) DO NOTHING
    `.execute(db);

    // Attachments on the vehicle file, its renewals and its maintenance records.
    await sql`ALTER TABLE attachments DROP CONSTRAINT attachments_entity_type_whitelist`.execute(db);
    await sql`
      ALTER TABLE attachments ADD CONSTRAINT attachments_entity_type_whitelist CHECK (
        entity_type IN (
          'sales_invoice', 'purchase_invoice', 'sales_order', 'purchase_order',
          'product', 'supplier', 'customer', 'journal_entry', 'employee',
          'vehicle', 'vehicle_document', 'vehicle_service'
        )
      )
    `.execute(db);

    await sql`
      INSERT INTO permissions (id, key, description) VALUES
        (gen_random_uuid(), 'fleet.view', 'View vehicles, their renewals, maintenance and alerts'),
        (gen_random_uuid(), 'fleet.manage', 'Manage the vehicle file, drivers, renewals and maintenance plans'),
        (gen_random_uuid(), 'fleet.services.manage', 'Record and void maintenance and odometer readings')
      ON CONFLICT (key) DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${OWNER_ROLE_ID}::uuid, p.id FROM permissions p
      WHERE p.key IN ('fleet.view', 'fleet.manage', 'fleet.services.manage')
        AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);

    await sql`
      INSERT INTO tenant_feature_toggles (feature_key, enabled, updated_at)
      VALUES ('fleet', false, now())
      ON CONFLICT (feature_key) DO NOTHING
    `.execute(db);
  },
};

export default migration;
