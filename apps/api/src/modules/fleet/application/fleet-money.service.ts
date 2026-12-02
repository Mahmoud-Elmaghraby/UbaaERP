import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { FleetSettingsDto, UpdateFleetSettingsDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { OutboxWriterService } from '../../../shared/outbox/application/services/outbox-writer.service';
import { TreasuryMovementRegistry } from '../../../shared/treasury/treasury-movements';
import { assertTreasuryAccess } from '../../../shared/treasury/treasury-access';
import { FeatureAvailabilityService } from '../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import {
  FLEET_COST_ENTITY_TYPES,
  FLEET_COST_POSTED,
  FLEET_COST_VOIDED,
  type FleetCostDocument,
  type FleetCostPostedMetadata,
  type FleetCostVoidedMetadata,
} from '../../../shared/events/fleet-cost-event';

export interface FleetActor {
  schema: string;
  userId: string | null;
}

export type FleetCostKind = 'fuel' | 'maintenance' | 'licence' | 'rent';

export interface FleetCategory {
  id: string;
  name: string;
  chart_of_account_id: string | null;
}

export interface PayingTreasury {
  id: string;
  name: string;
  kind: string;
  branch_id: string | null;
  employee_id: string | null;
}

const SETTING_COLUMN = {
  fuel: 'fuel_category_id',
  maintenance: 'maintenance_category_id',
  licence: 'licence_category_id',
  rent: 'rent_category_id',
} as const;

/**
 * The money rules every fleet cost shares (migration 0161): the expense item of each kind of cost (fleet
 * settings), paying from a treasury (active, company currency, the user's withdraw right, enough cash — except a
 * custody, which may go negative like an expense voucher from it), paying on a supplier's account (needs
 * Accounting, since only the ledger carries a supplier's balance outside purchase invoices), and the outbox
 * events Accounting listens to. Fleet never calls Treasury or Accounting (CLAUDE.md §2.6).
 */
@Injectable()
export class FleetMoneyService {
  constructor(
    private readonly outbox: OutboxWriterService,
    private readonly movements: TreasuryMovementRegistry,
    private readonly features: FeatureAvailabilityService,
  ) {}

  // ── settings ───────────────────────────────────────────────────────────────

  async settings(db: Kysely<TenantDatabase>): Promise<FleetSettingsDto> {
    const row = await db
      .selectFrom('fleet_settings as s')
      .leftJoin('treasury_categories as f', 'f.id', 's.fuel_category_id')
      .leftJoin('treasury_categories as m', 'm.id', 's.maintenance_category_id')
      .leftJoin('treasury_categories as l', 'l.id', 's.licence_category_id')
      .leftJoin('treasury_categories as r', 'r.id', 's.rent_category_id')
      .select([
        's.fuel_category_id',
        'f.name as fuel_name',
        's.maintenance_category_id',
        'm.name as maintenance_name',
        's.licence_category_id',
        'l.name as licence_name',
        's.rent_category_id',
        'r.name as rent_name',
      ])
      .where('s.id', '=', 1)
      .executeTakeFirst();
    return {
      fuelCategoryId: row?.fuel_category_id ?? null,
      fuelCategoryName: row?.fuel_name ?? null,
      maintenanceCategoryId: row?.maintenance_category_id ?? null,
      maintenanceCategoryName: row?.maintenance_name ?? null,
      licenceCategoryId: row?.licence_category_id ?? null,
      licenceCategoryName: row?.licence_name ?? null,
      rentCategoryId: row?.rent_category_id ?? null,
      rentCategoryName: row?.rent_name ?? null,
    };
  }

  async updateSettings(db: Kysely<TenantDatabase>, input: UpdateFleetSettingsDto): Promise<FleetSettingsDto> {
    const ids = [input.fuelCategoryId, input.maintenanceCategoryId, input.licenceCategoryId, input.rentCategoryId].filter((id): id is string => !!id);
    for (const id of ids) await this.expenseCategory(db, id);
    await db
      .insertInto('fleet_settings')
      .values({
        id: 1,
        fuel_category_id: input.fuelCategoryId ?? null,
        maintenance_category_id: input.maintenanceCategoryId ?? null,
        licence_category_id: input.licenceCategoryId ?? null,
        rent_category_id: input.rentCategoryId ?? null,
      })
      .onConflict((oc) =>
        oc.column('id').doUpdateSet({
          ...(input.fuelCategoryId !== undefined ? { fuel_category_id: input.fuelCategoryId } : {}),
          ...(input.maintenanceCategoryId !== undefined ? { maintenance_category_id: input.maintenanceCategoryId } : {}),
          ...(input.licenceCategoryId !== undefined ? { licence_category_id: input.licenceCategoryId } : {}),
          ...(input.rentCategoryId !== undefined ? { rent_category_id: input.rentCategoryId } : {}),
          updated_at: new Date(),
        }),
      )
      .execute();
    return this.settings(db);
  }

  /** The expense item a kind of cost uses now (refused when none is set or it was switched off). */
  async category(db: Kysely<TenantDatabase>, kind: FleetCostKind): Promise<FleetCategory> {
    const row = await db.selectFrom('fleet_settings').select(SETTING_COLUMN[kind]).where('id', '=', 1).executeTakeFirst();
    const id = (row as Record<string, string | null> | undefined)?.[SETTING_COLUMN[kind]] ?? null;
    if (!id) throw new BusinessRuleError('No expense item is set for this fleet cost.', { code: 'FLEET.COST_CATEGORY_MISSING', params: { kind } });
    return this.expenseCategory(db, id);
  }

  async categoryById(db: Kysely<TenantDatabase>, id: string | null, kind: FleetCostKind): Promise<FleetCategory> {
    if (!id) return this.category(db, kind);
    const row = await db.selectFrom('treasury_categories').select(['id', 'name', 'chart_of_account_id']).where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('TREASURY_CATEGORY', id);
    return row;
  }

  private async expenseCategory(db: Kysely<TenantDatabase>, id: string): Promise<FleetCategory> {
    const row = await db
      .selectFrom('treasury_categories')
      .select(['id', 'name', 'kind', 'is_active', 'chart_of_account_id'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw entityNotFound('TREASURY_CATEGORY', id);
    if (row.kind !== 'expense' || !row.is_active) {
      throw new BusinessRuleError(`Item "${row.name}" can't be used on this voucher.`, { code: 'TREASURY_CATEGORY.WRONG_KIND', params: { name: row.name } });
    }
    return { id: row.id, name: row.name, chart_of_account_id: row.chart_of_account_id };
  }

  // ── paying ─────────────────────────────────────────────────────────────────

  async companyCurrency(db: Kysely<TenantDatabase>): Promise<string> {
    const row = await db.selectFrom('tenant_settings').select('currency_code').limit(1).executeTakeFirst();
    return row?.currency_code ?? 'EGP';
  }

  /**
   * A treasury paying `amountMinor` now, inside the document's transaction and before it is written: active, in
   * the company currency, the actor's withdraw right, and the cash it holds (a custody may go negative: its
   * holder paid the rest from his pocket, as with an expense voucher from a custody).
   */
  async payFromTreasury(trx: Kysely<TenantDatabase>, treasuryId: string, amountMinor: bigint, currency: string, actor: FleetActor): Promise<PayingTreasury> {
    const treasury = await this.usableTreasury(trx, treasuryId, currency);
    await assertTreasuryAccess(trx, actor.userId, treasury.id, 'withdraw');
    if (treasury.kind !== 'custody') await this.movements.assertCanWithdraw(trx, treasury.id, amountMinor);
    return treasury;
  }

  /** Undoing a treasury payment needs the same right as making it (like cancelling a voucher). */
  async assertCanUndoTreasury(trx: Kysely<TenantDatabase>, treasuryId: string, actor: FleetActor): Promise<void> {
    await assertTreasuryAccess(trx, actor.userId, treasuryId, 'withdraw');
  }

  async usableTreasury(db: Kysely<TenantDatabase>, treasuryId: string, currency: string): Promise<PayingTreasury> {
    const row = await db
      .selectFrom('treasuries')
      .select(['id', 'name', 'kind', 'currency', 'is_active', 'branch_id', 'employee_id'])
      .where('id', '=', treasuryId)
      .executeTakeFirst();
    if (!row) throw entityNotFound('TREASURY', treasuryId);
    if (!row.is_active) throw new BusinessRuleError(`Treasury "${row.name}" is inactive.`, { code: 'TREASURY.INACTIVE', params: { name: row.name } });
    if (row.currency !== currency) {
      throw new BusinessRuleError('Fleet costs are paid in the company currency.', { code: 'FLEET.TREASURY_CURRENCY', params: { name: row.name, currency } });
    }
    return { id: row.id, name: row.name, kind: row.kind, branch_id: row.branch_id, employee_id: row.employee_id };
  }

  /** On a supplier's account: the supplier exists and Accounting is on (its balance lives in the ledger). */
  async assertOnAccount(db: Kysely<TenantDatabase>, supplierId: string, actor: FleetActor): Promise<{ id: string; name: string }> {
    if (!(await this.features.isEnabled(db, actor.schema, FEATURE_KEYS.ACCOUNTING))) {
      throw new BusinessRuleError('Paying on a supplier account needs Accounting.', { code: 'FLEET.ON_ACCOUNT_NEEDS_ACCOUNTING' });
    }
    const supplier = await db.selectFrom('suppliers').select(['id', 'name', 'is_active']).where('id', '=', supplierId).executeTakeFirst();
    if (!supplier) throw entityNotFound('SUPPLIER', supplierId);
    if (!supplier.is_active) throw new BusinessRuleError(`Supplier "${supplier.name}" is inactive.`, { code: 'FLEET.SUPPLIER_INACTIVE', params: { name: supplier.name } });
    return { id: supplier.id, name: supplier.name };
  }

  // ── events ─────────────────────────────────────────────────────────────────

  writePosted(trx: Kysely<TenantDatabase>, actor: FleetActor, entityId: string, metadata: FleetCostPostedMetadata): Promise<void> {
    return this.write(trx, FLEET_COST_POSTED, 'posted', actor, metadata.document, entityId, metadata);
  }

  writeVoided(trx: Kysely<TenantDatabase>, actor: FleetActor, entityId: string, metadata: FleetCostVoidedMetadata): Promise<void> {
    return this.write(trx, FLEET_COST_VOIDED, 'voided', actor, metadata.document, entityId, metadata);
  }

  private write(
    trx: Kysely<TenantDatabase>,
    eventType: string,
    action: string,
    actor: FleetActor,
    document: FleetCostDocument,
    entityId: string,
    metadata: object,
  ): Promise<void> {
    return this.outbox.write(trx, eventType, {
      schema: actor.schema,
      entityType: FLEET_COST_ENTITY_TYPES[document],
      entityId,
      action,
      actorUserId: actor.userId,
      occurredAt: new Date(),
      metadata: metadata as Record<string, unknown>,
    });
  }
}

/** The void date: given or today, never before the document. */
export function voidDateFor(documentDate: string, given: string | undefined, today: string): string {
  const date = given ?? (today > documentDate ? today : documentDate);
  if (date < documentDate) {
    throw new BusinessRuleError('The void date is before the document.', { code: 'FLEET.VOID_BEFORE_DATE', params: { date: documentDate } });
  }
  return date;
}
