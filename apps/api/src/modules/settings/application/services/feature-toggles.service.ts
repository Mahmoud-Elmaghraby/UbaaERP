import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { TenantFeatureTogglesRepository } from '../../../../shared/plans/tenant-feature-toggles.repository';
import { PlanResolverService } from '../../../../shared/plans/plan-resolver.service';
import { ALL_FEATURE_KEYS, type FeatureKey } from '../../../../shared/plans/feature-catalog';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import { featureGatedOutboxEvents } from '../../../../shared/events/on-outbox-event.decorator';
import {
  OUTBOX_EVENT_REPOSITORY,
  type OutboxEventRepository,
} from '../../../../shared/outbox/application/ports/outbox-event.repository';

export interface FeatureToggleView {
  featureKey: FeatureKey;
  grantedByPlan: boolean;
  enabled: boolean;
  updatedAt: Date | null;
}

/**
 * Backs the Settings "Modules" tab — Layer 2 of the platform-
 * flexibility design (claude/platform-flexibility-strategy.md). Plain
 * application service, no port/DI-token pair of its own: both
 * dependencies below are already globally provided (PlansModule), same
 * treatment TenantFeatureTogglesRepository's own comment explains.
 */
@Injectable()
export class FeatureTogglesService {
  constructor(
    private readonly toggles: TenantFeatureTogglesRepository,
    private readonly plans: PlanResolverService,
    @Inject(OUTBOX_EVENT_REPOSITORY) private readonly outbox: OutboxEventRepository,
  ) {}

  async list(db: Kysely<TenantDatabase>, schema: string): Promise<FeatureToggleView[]> {
    const [grantedKeys, rows] = await Promise.all([
      this.plans.resolveFeatureKeysForSchema(schema),
      this.toggles.list(db),
    ]);
    const rowByKey = new Map(rows.map((row) => [row.featureKey, row]));

    return ALL_FEATURE_KEYS.map((featureKey) => {
      const row = rowByKey.get(featureKey);
      return {
        featureKey,
        grantedByPlan: grantedKeys.includes(featureKey),
        // Fail-open default (migration 0069's own comment): no row yet
        // means the tenant has never turned this module off.
        enabled: row?.enabled ?? true,
        updatedAt: row?.updatedAt ?? null,
      };
    });
  }

  async setEnabled(
    db: Kysely<TenantDatabase>,
    schema: string,
    featureKey: string,
    enabled: boolean,
    options: { confirm?: boolean } = {},
  ): Promise<FeatureToggleView> {
    if (!ALL_FEATURE_KEYS.includes(featureKey as FeatureKey)) {
      throw new BusinessRuleError(`Unknown feature key "${featureKey}".`, {
        code: 'FEATURE_TOGGLES.UNKNOWN_FEATURE_KEY',
        params: { featureKey },
      });
    }

    const grantedKeys = await this.plans.resolveFeatureKeysForSchema(schema);
    // Layer 1 is the ceiling: a tenant can turn OFF anything (even
    // something their plan no longer grants, harmlessly — PlanFeatureGuard
    // already blocks it either way), but can only turn something ON if
    // their plan actually includes it. Rejecting this clearly here beats
    // silently accepting a toggle that would never take effect.
    if (enabled && !grantedKeys.includes(featureKey as FeatureKey)) {
      throw new BusinessRuleError(`Cannot enable "${featureKey}" — this tenant's plan does not include it.`, {
        code: 'FEATURE_TOGGLES.NOT_GRANTED_BY_PLAN',
        params: { featureKey },
      });
    }

    if (!enabled) await this.assertSafeToDisable(db, featureKey as FeatureKey, options.confirm === true);

    const row = await this.toggles.setEnabled(db, featureKey, enabled);
    return {
      featureKey: featureKey as FeatureKey,
      grantedByPlan: grantedKeys.includes(featureKey as FeatureKey),
      enabled: row.enabled,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * A feature whose handlers consume outbox events (today: Accounting — every automatic journal
   * entry) drops those events while it is off: the dispatcher marks them processed without a
   * journal entry, for good (see the decision note in shared/events/outbox-feature-gate.ts).
   * So switching it off:
   *  - is refused while any of its events is still pending / processing / failed — those were
   *    recorded while it was on and must reach the ledger first (or be dealt with in Settings ›
   *    Background operations);
   *  - otherwise needs an explicit confirmation, because documents recorded while it is off will
   *    never be posted, even after it is switched back on.
   * Remaining race: an event written between this check and the toggle commit, and dispatched
   * after it, is still skipped. The window is the length of one request; the confirmation tells
   * the user to switch off at a quiet moment.
   */
  private async assertSafeToDisable(db: Kysely<TenantDatabase>, featureKey: FeatureKey, confirmed: boolean): Promise<void> {
    const eventTypes = featureGatedOutboxEvents(featureKey);
    if (eventTypes.length === 0) return;
    const pending = await this.outbox.countUnprocessed(db, eventTypes);
    if (pending > 0) {
      throw new BusinessRuleError(`Cannot turn off "${featureKey}" — ${pending} event(s) still have to be posted.`, {
        code: 'FEATURE_TOGGLES.PENDING_POSTINGS',
        params: { featureKey, count: pending },
      });
    }
    if (!confirmed) {
      throw new BusinessRuleError(`Turning off "${featureKey}" must be confirmed explicitly.`, {
        code: 'FEATURE_TOGGLES.CONFIRMATION_REQUIRED',
        params: { featureKey },
      });
    }
  }
}
