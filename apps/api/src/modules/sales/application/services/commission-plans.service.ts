import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type {
  CommissionPlanDto,
  CopyRepTargetsDto,
  RepTargetsDto,
  SaveCommissionPlanDto,
  SaveRepTargetsDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { BusinessRuleError, isPostgresForeignKeyViolation, isPostgresUniqueViolation } from '../../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../../shared/errors/entity-errors';
import { normalizeTiers } from '../../domain/commission';

/**
 * Commission plans and monthly targets (migration 0157). Plain CRUD around the plan rules
 * (CLAUDE.md §2.1): the money flow lives in CommissionSheetsService.
 */
@Injectable()
export class CommissionPlansService {
  async listPlans(db: Kysely<TenantDatabase>): Promise<CommissionPlanDto[]> {
    const plans = await db
      .selectFrom('commission_plans as p')
      .selectAll('p')
      .select(sql<string>`(SELECT count(*) FROM sales_reps r WHERE r.commission_plan_id = p.id)`.as('rep_count'))
      .orderBy('p.is_active', 'desc')
      .orderBy('p.name')
      .execute();
    const tiers = plans.length
      ? await db.selectFrom('commission_plan_tiers').selectAll().where('plan_id', 'in', plans.map((p) => p.id)).orderBy('from_percent').execute()
      : [];
    return plans.map((p) => ({
      id: p.id,
      name: p.name,
      basis: p.basis as CommissionPlanDto['basis'],
      kind: p.kind as CommissionPlanDto['kind'],
      rate: p.rate === null ? null : Number(p.rate),
      tiers: tiers.filter((t) => t.plan_id === p.id).map((t) => ({ fromPercent: Number(t.from_percent), rate: Number(t.rate) })),
      isActive: p.is_active,
      repCount: Number(p.rep_count),
    }));
  }

  async getPlan(db: Kysely<TenantDatabase>, id: string): Promise<CommissionPlanDto> {
    const plan = (await this.listPlans(db)).find((p) => p.id === id);
    if (!plan) throw entityNotFound('COMMISSION_PLAN', id);
    return plan;
  }

  async savePlan(db: Kysely<TenantDatabase>, id: string | null, input: SaveCommissionPlanDto): Promise<CommissionPlanDto> {
    let tiers: { fromPercent: number; rate: number }[] = [];
    if (input.kind === 'tiered') {
      const normalized = normalizeTiers(input.tiers ?? []);
      if (normalized.error) {
        throw new BusinessRuleError('The plan tiers are not valid.', { code: `COMMISSION_PLAN.${normalized.error}` });
      }
      tiers = normalized.tiers;
    }
    const planId = id ?? randomUUID();
    try {
      await withTransaction(db, async (trx) => {
        const values = {
          name: input.name,
          basis: input.basis,
          kind: input.kind,
          rate: input.kind === 'fixed' ? String(input.rate) : null,
          is_active: input.isActive ?? true,
        };
        if (id) {
          const updated = await trx.updateTable('commission_plans').set({ ...values, updated_at: new Date() }).where('id', '=', id).executeTakeFirst();
          if (!updated.numUpdatedRows) throw entityNotFound('COMMISSION_PLAN', id);
          await trx.deleteFrom('commission_plan_tiers').where('plan_id', '=', id).execute();
        } else {
          await trx.insertInto('commission_plans').values({ id: planId, ...values }).execute();
        }
        if (tiers.length) {
          await trx
            .insertInto('commission_plan_tiers')
            .values(tiers.map((t) => ({ id: randomUUID(), plan_id: planId, from_percent: String(t.fromPercent), rate: String(t.rate) })))
            .execute();
        }
      });
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('COMMISSION_PLAN', 'name', input.name);
      throw err;
    }
    return this.getPlan(db, planId);
  }

  /** Only a plan no rep uses; past sheets keep the plan's name on their lines. */
  async deletePlan(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    try {
      const deleted = await db.deleteFrom('commission_plans').where('id', '=', id).executeTakeFirst();
      if (!deleted.numDeletedRows) throw entityNotFound('COMMISSION_PLAN', id);
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new BusinessRuleError('Reps are on this plan — move them first or deactivate it.', { code: 'COMMISSION_PLAN.IN_USE' });
      }
      throw err;
    }
  }

  // ── monthly targets ─────────────────────────────────────────────────────

  async targets(db: Kysely<TenantDatabase>, month: string): Promise<RepTargetsDto> {
    const currency = (await db.selectFrom('tenant_settings').select('currency_code').executeTakeFirst())?.currency_code ?? 'EGP';
    const rows = await db
      .selectFrom('sales_reps as r')
      .leftJoin('commission_plans as p', 'p.id', 'r.commission_plan_id')
      .leftJoin('sales_rep_targets as t', (join) => join.onRef('t.sales_rep_id', '=', 'r.id').on('t.month', '=', `${month}-01`))
      .select(['r.id', 'r.code', 'r.name', 'r.is_active', 'p.name as plan_name', 't.target_minor'])
      .where((eb) => eb.or([eb('r.is_active', '=', true), eb('t.id', 'is not', null)]))
      .orderBy('r.is_active', 'desc')
      .orderBy('r.name')
      .execute();
    return {
      month,
      currency,
      rows: rows.map((r) => ({
        salesRepId: r.id,
        salesRepCode: r.code,
        salesRepName: r.name,
        isActive: r.is_active,
        planName: r.plan_name,
        targetMinorUnits: r.target_minor === null ? null : String(r.target_minor),
      })),
    };
  }

  async saveTargets(db: Kysely<TenantDatabase>, input: SaveRepTargetsDto): Promise<RepTargetsDto> {
    const month = `${input.month}-01`;
    await withTransaction(db, async (trx) => {
      await assertMonthOpen(trx, month);
      for (const target of input.targets) {
        if (target.targetMinorUnits === null) {
          await trx.deleteFrom('sales_rep_targets').where('sales_rep_id', '=', target.salesRepId).where('month', '=', month).execute();
          continue;
        }
        try {
          await trx
            .insertInto('sales_rep_targets')
            .values({ id: randomUUID(), sales_rep_id: target.salesRepId, month, target_minor: target.targetMinorUnits })
            .onConflict((oc) => oc.columns(['sales_rep_id', 'month']).doUpdateSet({ target_minor: target.targetMinorUnits!, updated_at: new Date() }))
            .execute();
        } catch (err) {
          if (isPostgresForeignKeyViolation(err)) throw entityNotFound('SALES_REP', target.salesRepId);
          throw err;
        }
      }
    });
    return this.targets(db, input.month);
  }

  /** Copies one month's targets onto another (existing targets there are kept). */
  async copyTargets(db: Kysely<TenantDatabase>, input: CopyRepTargetsDto): Promise<RepTargetsDto> {
    if (input.fromMonth === input.toMonth) {
      throw new BusinessRuleError('Pick two different months.', { code: 'COMMISSION_TARGET.SAME_MONTH' });
    }
    await withTransaction(db, async (trx) => {
      await assertMonthOpen(trx, `${input.toMonth}-01`);
      await sql`
        INSERT INTO sales_rep_targets (id, sales_rep_id, month, target_minor)
        SELECT gen_random_uuid(), t.sales_rep_id, ${`${input.toMonth}-01`}::date, t.target_minor
          FROM sales_rep_targets t
          JOIN sales_reps r ON r.id = t.sales_rep_id AND r.is_active
         WHERE t.month = ${`${input.fromMonth}-01`}::date
        ON CONFLICT (sales_rep_id, month) DO NOTHING
      `.execute(trx);
    });
    return this.targets(db, input.toMonth);
  }
}

/** A month whose commission sheet is approved is settled: its targets no longer change. */
async function assertMonthOpen(db: Kysely<TenantDatabase>, month: string): Promise<void> {
  const approved = await db.selectFrom('commission_sheets').select('number').where('month', '=', month).where('status', '=', 'approved').executeTakeFirst();
  if (approved) {
    throw new BusinessRuleError(`The month's commission sheet ${approved.number} is approved.`, {
      code: 'COMMISSION_TARGET.MONTH_APPROVED',
      params: { number: approved.number },
    });
  }
}
