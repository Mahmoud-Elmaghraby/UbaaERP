import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type {
  CreateTreasuryCategoryDto,
  TreasuryCategoryDto,
  TreasuryCategoryKindDto,
  UpdateTreasuryCategoryDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { BusinessRuleError, isPostgresUniqueViolation } from '../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../shared/errors/entity-errors';
import { FeatureAvailabilityService } from '../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { assertPostableAccount } from '../../../shared/accounting-mappings/accounting-mapping-guard';

/**
 * Expense and income items (بنود المصروفات والإيرادات) a voucher is booked against. Plain CRUD.
 *
 * While Accounting is on, an active item must name the chart account its vouchers post to
 * (pre-go-live audit 2026-11-20): an item without one let a voucher be saved and move the cash,
 * then its journal entry failed in the background with "mapping missing". The item's account must
 * also take postings (active, not a group). With Accounting off the account stays optional.
 */
@Injectable()
export class TreasuryCategoriesService {
  constructor(private readonly features: FeatureAvailabilityService) {}

  async list(db: Kysely<TenantDatabase>, kind?: TreasuryCategoryKindDto): Promise<TreasuryCategoryDto[]> {
    let query = db.selectFrom('treasury_categories').selectAll();
    if (kind) query = query.where('kind', '=', kind);
    const rows = await query.orderBy('kind').orderBy('name').execute();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as TreasuryCategoryKindDto,
      name: r.name,
      chartOfAccountId: r.chart_of_account_id,
      isActive: r.is_active,
    }));
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<TreasuryCategoryDto> {
    const row = await db.selectFrom('treasury_categories').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('TREASURY_CATEGORY', id);
    return { id: row.id, kind: row.kind as TreasuryCategoryKindDto, name: row.name, chartOfAccountId: row.chart_of_account_id, isActive: row.is_active };
  }

  async create(db: Kysely<TenantDatabase>, schema: string, input: CreateTreasuryCategoryDto): Promise<TreasuryCategoryDto> {
    await this.assertAccount(db, schema, input.name, input.chartOfAccountId ?? null);
    const id = randomUUID();
    try {
      await db
        .insertInto('treasury_categories')
        .values({ id, kind: input.kind, name: input.name, chart_of_account_id: input.chartOfAccountId ?? null })
        .execute();
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('TREASURY_CATEGORY', 'name', input.name);
      throw err;
    }
    return this.getById(db, id);
  }

  async update(db: Kysely<TenantDatabase>, schema: string, id: string, input: UpdateTreasuryCategoryDto): Promise<TreasuryCategoryDto> {
    const existing = await this.getById(db, id);
    const accountId = input.chartOfAccountId !== undefined ? input.chartOfAccountId : existing.chartOfAccountId;
    const active = input.isActive ?? existing.isActive;
    // An item being switched off needs no account; an unchanged account is not re-validated.
    if (active && (accountId === null || accountId !== existing.chartOfAccountId || !existing.isActive)) {
      await this.assertAccount(db, schema, input.name ?? existing.name, accountId);
    }
    try {
      await db
        .updateTable('treasury_categories')
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.chartOfAccountId !== undefined ? { chart_of_account_id: input.chartOfAccountId } : {}),
          ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('TREASURY_CATEGORY', 'name', input.name);
      throw err;
    }
    return this.getById(db, id);
  }

  private async assertAccount(
    db: Kysely<TenantDatabase>,
    schema: string,
    name: string,
    accountId: string | null,
  ): Promise<void> {
    if (!(await this.features.isEnabled(db, schema, FEATURE_KEYS.ACCOUNTING))) return;
    if (!accountId) {
      throw new BusinessRuleError(`Item "${name}" needs a chart account while Accounting is on.`, {
        code: 'TREASURY_CATEGORY.ACCOUNT_REQUIRED',
        params: { name },
      });
    }
    await assertPostableAccount(db, accountId);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const category = await this.getById(db, id);
    const used = await db.selectFrom('treasury_vouchers').select('id').where('category_id', '=', id).limit(1).executeTakeFirst();
    if (used) {
      throw new BusinessRuleError(`Item "${category.name}" is used by vouchers.`, {
        code: 'TREASURY_CATEGORY.IN_USE',
        params: { name: category.name },
      });
    }
    await db.deleteFrom('treasury_categories').where('id', '=', id).execute();
  }
}
