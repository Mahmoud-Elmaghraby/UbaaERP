import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * Light fleet, part 3b — trips (owner's design 2026-11-30, docs/handover/07-decisions-log.md: "a vehicle movement log
 * with optional deliveries: vehicle, driver, helper, optional rep, time and odometer out / in, route or area, purpose;
 * when the deliveries switch is on, delivery notes can be attached and a manifest printed, each marked delivered /
 * returned. No cash collection on the trip").
 *
 *  - vehicle_trips (TR-): planned → out → returned, or cancelled while planned. The driver and the helper are an
 *    employee (HR) or just a name; the rep is optional (default: the rep whose van this vehicle is). Going out and
 *    coming back each add an odometer reading (source 'trip') to the vehicle's log when one is given.
 *    One trip out per vehicle at a time.
 *  - vehicle_trip_deliveries: confirmed delivery notes on the trip, in loading order, each pending / delivered /
 *    returned. A delivery sits on at most one live trip (planned / out, or returned with it delivered); one that came
 *    back (returned) may go out again on another trip. Marking is a record only: it moves no stock and no money
 *    (goods brought back go through a sales return as before; collection stays on receipts / «collect now»).
 *  - Permissions: fleet.trips.manage (plan, edit, cancel, any trip), fleet.trips.drive (a driver takes out, marks and
 *    brings back only the trips he drives).
 */
const migration: TenantMigration = {
  name: '0163_fleet_trips',
  async up(db) {
    await sql`
      CREATE TABLE vehicle_trips (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        vehicle_id UUID NOT NULL REFERENCES vehicles (id) ON DELETE RESTRICT,
        branch_id UUID NOT NULL REFERENCES branches (id),
        trip_date DATE NOT NULL,
        driver_employee_id UUID REFERENCES employees (id),
        driver_name TEXT NOT NULL,
        helper_employee_id UUID REFERENCES employees (id),
        helper_name TEXT,
        sales_rep_id UUID REFERENCES sales_reps (id),
        route TEXT,
        purpose TEXT,
        status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'out', 'returned', 'cancelled')),
        out_at TIMESTAMPTZ,
        odometer_out NUMERIC(12, 1) CHECK (odometer_out IS NULL OR odometer_out >= 0),
        in_at TIMESTAMPTZ,
        odometer_in NUMERIC(12, 1) CHECK (odometer_in IS NULL OR odometer_in >= 0),
        cancel_reason TEXT,
        notes TEXT,
        created_by UUID REFERENCES users (id),
        out_by UUID REFERENCES users (id),
        in_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicle_trips_out CHECK (status IN ('planned', 'cancelled') OR out_at IS NOT NULL),
        CONSTRAINT vehicle_trips_in CHECK ((status = 'returned') = (in_at IS NOT NULL)),
        CONSTRAINT vehicle_trips_times CHECK (in_at IS NULL OR in_at >= out_at),
        CONSTRAINT vehicle_trips_km CHECK (odometer_in IS NULL OR odometer_out IS NULL OR odometer_in >= odometer_out)
      )
    `.execute(db);
    await sql`CREATE UNIQUE INDEX vehicle_trips_out_idx ON vehicle_trips (vehicle_id) WHERE status = 'out'`.execute(db);
    await sql`CREATE INDEX vehicle_trips_vehicle_idx ON vehicle_trips (vehicle_id, trip_date)`.execute(db);
    await sql`CREATE INDEX vehicle_trips_date_idx ON vehicle_trips (trip_date)`.execute(db);
    await sql`CREATE INDEX vehicle_trips_driver_idx ON vehicle_trips (driver_employee_id) WHERE driver_employee_id IS NOT NULL`.execute(db);

    await sql`
      CREATE TABLE vehicle_trip_deliveries (
        id UUID PRIMARY KEY,
        trip_id UUID NOT NULL REFERENCES vehicle_trips (id) ON DELETE CASCADE,
        delivery_id UUID NOT NULL REFERENCES deliveries (id) ON DELETE RESTRICT,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        result TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending', 'delivered', 'returned')),
        result_note TEXT,
        marked_at TIMESTAMPTZ,
        marked_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT vehicle_trip_deliveries_once UNIQUE (trip_id, delivery_id)
      )
    `.execute(db);
    await sql`CREATE INDEX vehicle_trip_deliveries_delivery_idx ON vehicle_trip_deliveries (delivery_id)`.execute(db);

    await sql`
      INSERT INTO permissions (id, key, description) VALUES
        (gen_random_uuid(), 'fleet.trips.manage', 'Plan, edit and cancel vehicle trips and attach delivery notes'),
        (gen_random_uuid(), 'fleet.trips.drive', 'Take out, mark the deliveries of and bring back the trips one drives')
      ON CONFLICT (key) DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${OWNER_ROLE_ID}::uuid, p.id FROM permissions p
      WHERE p.key IN ('fleet.trips.manage', 'fleet.trips.drive') AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);
  },
};

export default migration;
