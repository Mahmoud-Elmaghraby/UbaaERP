import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { SalesRepDto, SaveSalesRepDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import {
  BusinessRuleError,
  isPostgresForeignKeyViolation,
  isPostgresUniqueViolation,
} from '../../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../../shared/errors/entity-errors';

/**
 * Sales representatives (المندوبين) — who a sale counts for. Plain CRUD
 * (CLAUDE.md §2.1: lookup table, no aggregate). A rep may be linked to a
 * system user and an HR employee, and carries its commission plan (migration 0157).
 */
@Injectable()
export class SalesRepsService {
  async list(db: Kysely<TenantDatabase>): Promise<SalesRepDto[]> {
    const rows = await this.base(db).orderBy('r.is_active', 'desc').orderBy('r.name').execute();
    return rows.map(toDto);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<SalesRepDto> {
    const row = await this.base(db).where('r.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('SALES_REP', id);
    return toDto(row);
  }

  async save(db: Kysely<TenantDatabase>, id: string | null, input: SaveSalesRepDto): Promise<SalesRepDto> {
    const values = {
      code: input.code,
      name: input.name,
      phone: input.phone?.trim() || null,
      user_id: input.userId ?? null,
      // Left out → unchanged (a client that doesn't know the field must not drop the link).
      ...(input.employeeId === undefined ? {} : { employee_id: input.employeeId }),
      ...(input.commissionPlanId === undefined ? {} : { commission_plan_id: input.commissionPlanId }),
      ...(input.vanWarehouseId === undefined ? {} : { van_warehouse_id: input.vanWarehouseId }),
      is_active: input.isActive ?? true,
    };
    const repId = id ?? randomUUID();
    if (input.vanWarehouseId) {
      const van = await db.selectFrom('warehouses').select('kind').where('id', '=', input.vanWarehouseId).executeTakeFirst();
      if (!van) throw entityNotFound('WAREHOUSE', input.vanWarehouseId);
      if (van.kind !== 'van') throw new BusinessRuleError('The warehouse is not a van.', { code: 'SALES_REP.VAN_NOT_A_VAN' });
    }
    try {
      if (id) {
        const updated = await db.updateTable('sales_reps').set({ ...values, updated_at: new Date() }).where('id', '=', id).executeTakeFirst();
        if (!updated.numUpdatedRows) throw entityNotFound('SALES_REP', id);
      } else {
        await db.insertInto('sales_reps').values({ id: repId, ...values }).execute();
      }
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        if (constraintOf(err) === 'sales_reps_van_warehouse_idx') {
          throw new BusinessRuleError('This van is already linked to another sales rep.', { code: 'SALES_REP.VAN_TAKEN' });
        }
        if (constraintOf(err) === 'sales_reps_employee_idx') {
          throw new BusinessRuleError('This employee is already linked to another sales rep.', { code: 'SALES_REP.EMPLOYEE_TAKEN' });
        }
        throw duplicateEntity('SALES_REP', 'code', input.code);
      }
      if (isPostgresForeignKeyViolation(err)) {
        if (constraintOf(err).includes('employee')) {
          throw new BusinessRuleError('The selected employee does not exist.', { code: 'SALES_REP.EMPLOYEE_NOT_FOUND' });
        }
        if (constraintOf(err).includes('van_warehouse')) throw entityNotFound('WAREHOUSE', input.vanWarehouseId ?? '');
        if (constraintOf(err).includes('commission_plan')) throw entityNotFound('COMMISSION_PLAN', input.commissionPlanId ?? '');
        throw new BusinessRuleError('The selected user does not exist.', { code: 'SALES_REP.USER_NOT_FOUND' });
      }
      throw err;
    }
    return this.getById(db, repId);
  }

  /** Only a rep nothing points at; otherwise deactivate it. */
  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    try {
      const deleted = await db.deleteFrom('sales_reps').where('id', '=', id).executeTakeFirst();
      if (!deleted.numDeletedRows) throw entityNotFound('SALES_REP', id);
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new BusinessRuleError('This sales rep is used by customers or documents — deactivate it instead.', {
          code: 'SALES_REP.IN_USE',
        });
      }
      throw err;
    }
  }

  private base(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('sales_reps as r')
      .leftJoin('users as u', 'u.id', 'r.user_id')
      .leftJoin('employees as e', 'e.id', 'r.employee_id')
      .leftJoin('commission_plans as cp', 'cp.id', 'r.commission_plan_id')
      .leftJoin('warehouses as w', 'w.id', 'r.van_warehouse_id')
      .selectAll('r')
      .select(['u.full_name as user_name', 'u.default_treasury_id as user_box_id', 'e.full_name as employee_name', 'cp.name as commission_plan_name', 'w.name as van_warehouse_name']);
  }
}

/**
 * The rep a new sales document gets:
 *  - `requested` given (string) → that rep, which must exist and be active;
 *  - `requested` null → no rep;
 *  - `requested` undefined → `fallback` (the order's / customer's default), kept
 *    only while that rep is still active.
 */
export async function resolveSalesRepId(
  db: Kysely<TenantDatabase>,
  requested: string | null | undefined,
  fallback: string | null,
): Promise<string | null> {
  if (requested === null) return null;
  const id = requested ?? fallback;
  if (!id) return null;
  const rep = await db.selectFrom('sales_reps').select(['id', 'name', 'is_active']).where('id', '=', id).executeTakeFirst();
  if (requested === undefined) return rep?.is_active ? rep.id : null;
  if (!rep) throw entityNotFound('SALES_REP', id);
  if (!rep.is_active) {
    throw new BusinessRuleError(`Sales rep "${rep.name}" is inactive.`, { code: 'SALES_REP.INACTIVE', params: { name: rep.name } });
  }
  return rep.id;
}

function toDto(row: {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  user_id: string | null;
  user_name: string | null;
  user_box_id?: string | null;
  employee_id: string | null;
  employee_name: string | null;
  commission_plan_id: string | null;
  commission_plan_name: string | null;
  van_warehouse_id: string | null;
  van_warehouse_name: string | null;
  is_active: boolean;
}): SalesRepDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    phone: row.phone,
    userId: row.user_id,
    userName: row.user_name,
    userHasBox: row.user_box_id != null,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    commissionPlanId: row.commission_plan_id,
    commissionPlanName: row.commission_plan_name,
    vanWarehouseId: row.van_warehouse_id,
    vanWarehouseName: row.van_warehouse_name,
    isActive: row.is_active,
  };
}

function constraintOf(err: unknown): string {
  return typeof err === 'object' && err !== null && 'constraint' in err ? String((err as { constraint: unknown }).constraint ?? '') : '';
}
