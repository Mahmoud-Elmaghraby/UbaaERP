import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Gap #16: reps and drivers never use the fingerprint device, so rebuilding the attendance sheet
 * marked them absent every day and payroll deducted their salary. `attendance_tracked = false`
 * keeps an employee out of the sheet (no days → no absence or lateness deductions).
 * Existing data: when the device is in use (any punch on record), an employee with no punch ever
 * and no device number is taken as not tracked; with no punches at all everyone stays tracked.
 */
const migration: TenantMigration = {
  name: '0140_employee_attendance_tracked',
  async up(db) {
    await sql`ALTER TABLE employees ADD COLUMN attendance_tracked BOOLEAN NOT NULL DEFAULT TRUE`.execute(db);
    await sql`
      UPDATE employees e SET attendance_tracked = FALSE
       WHERE e.attendance_code IS NULL
         AND EXISTS (SELECT 1 FROM hr_attendance_punches)
         AND NOT EXISTS (SELECT 1 FROM hr_attendance_punches p WHERE p.employee_id = e.id)
    `.execute(db);
  },
};

export default migration;
