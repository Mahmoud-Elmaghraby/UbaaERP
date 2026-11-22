import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { TenantFeatureTogglesRepository } from '../../../../shared/plans/tenant-feature-toggles.repository';
import type { PlanResolverService } from '../../../../shared/plans/plan-resolver.service';
import { FEATURE_KEYS, ALL_FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import { FeatureTogglesService } from './feature-toggles.service';
import type { OutboxEventRepository } from '../../../../shared/outbox/application/ports/outbox-event.repository';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';

// PlanResolverService (only a mocked constructor argument here) imports the generated Prisma
// client; keep this unit spec runnable where `prisma generate` has not been run.
jest.mock('../../../../shared/database/prisma.service', () => ({ PrismaService: class {} }));

// Registers 'test.accounting.posted' as an event Accounting's gated listeners consume.
class GatedAccountingListener {
  @OnOutboxEvent('test.accounting.posted', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handle(): void {}
}
void GatedAccountingListener;

const FAKE_DB = {} as Kysely<TenantDatabase>;
const SCHEMA = 'acme';

function makeMockToggles(): jest.Mocked<TenantFeatureTogglesRepository> {
  return {
    list: jest.fn(),
    listDisabledFeatureKeys: jest.fn(),
    setEnabled: jest.fn(),
  } as unknown as jest.Mocked<TenantFeatureTogglesRepository>;
}

function makeMockPlans(): jest.Mocked<PlanResolverService> {
  return {
    resolveFeatureKeysForSchema: jest.fn(),
  } as unknown as jest.Mocked<PlanResolverService>;
}

describe('FeatureTogglesService', () => {
  let toggles: jest.Mocked<TenantFeatureTogglesRepository>;
  let plans: jest.Mocked<PlanResolverService>;
  let outbox: jest.Mocked<Pick<OutboxEventRepository, 'countUnprocessed'>>;
  let service: FeatureTogglesService;

  beforeEach(() => {
    toggles = makeMockToggles();
    plans = makeMockPlans();
    outbox = { countUnprocessed: jest.fn().mockResolvedValue(0) };
    service = new FeatureTogglesService(toggles, plans, outbox as unknown as OutboxEventRepository);
  });

  describe('list()', () => {
    it('defaults every catalog key with no stored row to enabled=true (fail-open)', async () => {
      plans.resolveFeatureKeysForSchema.mockResolvedValue(ALL_FEATURE_KEYS);
      toggles.list.mockResolvedValue([]);

      const result = await service.list(FAKE_DB, SCHEMA);

      expect(result).toHaveLength(ALL_FEATURE_KEYS.length);
      expect(result.every((r) => r.enabled === true)).toBe(true);
      expect(result.every((r) => r.grantedByPlan === true)).toBe(true);
    });

    it('reflects an explicit disabled row, and marks keys the plan does not grant', async () => {
      plans.resolveFeatureKeysForSchema.mockResolvedValue([FEATURE_KEYS.ACCOUNTING]);
      toggles.list.mockResolvedValue([
        { featureKey: FEATURE_KEYS.SALES_QUOTATIONS, enabled: false, updatedAt: new Date('2026-01-01') },
      ]);

      const result = await service.list(FAKE_DB, SCHEMA);

      const quotations = result.find((r) => r.featureKey === FEATURE_KEYS.SALES_QUOTATIONS);
      expect(quotations).toMatchObject({ enabled: false, grantedByPlan: false });

      const accounting = result.find((r) => r.featureKey === FEATURE_KEYS.ACCOUNTING);
      expect(accounting).toMatchObject({ enabled: true, grantedByPlan: true });
    });
  });

  describe('setEnabled()', () => {
    it('rejects an unknown feature key without touching the repository', async () => {
      await expect(service.setEnabled(FAKE_DB, SCHEMA, 'not-a-real-key', true)).rejects.toThrow(BusinessRuleError);
      expect(toggles.setEnabled).not.toHaveBeenCalled();
    });

    it('rejects enabling a feature the tenant\'s plan does not grant', async () => {
      plans.resolveFeatureKeysForSchema.mockResolvedValue([FEATURE_KEYS.ACCOUNTING]);

      await expect(
        service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.SALES_QUOTATIONS, true),
      ).rejects.toThrow(BusinessRuleError);
      expect(toggles.setEnabled).not.toHaveBeenCalled();
    });

    it('allows disabling a feature even if the plan no longer grants it (harmless, already blocked elsewhere)', async () => {
      plans.resolveFeatureKeysForSchema.mockResolvedValue([FEATURE_KEYS.ACCOUNTING]);
      toggles.setEnabled.mockResolvedValue({
        featureKey: FEATURE_KEYS.SALES_QUOTATIONS,
        enabled: false,
        updatedAt: new Date('2026-01-01'),
      });

      const result = await service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.SALES_QUOTATIONS, false);

      expect(result).toMatchObject({ enabled: false, grantedByPlan: false });
      expect(toggles.setEnabled).toHaveBeenCalledWith(FAKE_DB, FEATURE_KEYS.SALES_QUOTATIONS, false);
    });

    describe('turning off a feature whose listeners book the ledger (Accounting)', () => {
      beforeEach(() => {
        plans.resolveFeatureKeysForSchema.mockResolvedValue(ALL_FEATURE_KEYS);
        toggles.setEnabled.mockResolvedValue({ featureKey: FEATURE_KEYS.ACCOUNTING, enabled: false, updatedAt: new Date() });
      });

      it('is refused while its events are still unprocessed, even when confirmed', async () => {
        outbox.countUnprocessed.mockResolvedValue(3);
        await expect(
          service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.ACCOUNTING, false, { confirm: true }),
        ).rejects.toMatchObject({ code: 'FEATURE_TOGGLES.PENDING_POSTINGS', params: { count: 3 } });
        expect(outbox.countUnprocessed).toHaveBeenCalledWith(FAKE_DB, expect.arrayContaining(['test.accounting.posted']));
        expect(toggles.setEnabled).not.toHaveBeenCalled();
      });

      it('needs an explicit confirmation', async () => {
        await expect(service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.ACCOUNTING, false)).rejects.toMatchObject({
          code: 'FEATURE_TOGGLES.CONFIRMATION_REQUIRED',
        });
        expect(toggles.setEnabled).not.toHaveBeenCalled();
      });

      it('goes through once confirmed with nothing pending', async () => {
        await expect(
          service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.ACCOUNTING, false, { confirm: true }),
        ).resolves.toMatchObject({ enabled: false });
      });

      it('turning it back on needs neither', async () => {
        outbox.countUnprocessed.mockResolvedValue(5);
        toggles.setEnabled.mockResolvedValue({ featureKey: FEATURE_KEYS.ACCOUNTING, enabled: true, updatedAt: new Date() });
        await expect(service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.ACCOUNTING, true)).resolves.toMatchObject({ enabled: true });
      });
    });

    it('a feature with no gated listeners turns off without confirmation', async () => {
      plans.resolveFeatureKeysForSchema.mockResolvedValue(ALL_FEATURE_KEYS);
      toggles.setEnabled.mockResolvedValue({ featureKey: FEATURE_KEYS.SALES_QUOTATIONS, enabled: false, updatedAt: new Date() });
      await expect(service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.SALES_QUOTATIONS, false)).resolves.toMatchObject({ enabled: false });
      expect(outbox.countUnprocessed).not.toHaveBeenCalled();
    });

    it('enables a feature the plan grants and returns the updated view', async () => {
      plans.resolveFeatureKeysForSchema.mockResolvedValue(ALL_FEATURE_KEYS);
      toggles.setEnabled.mockResolvedValue({
        featureKey: FEATURE_KEYS.SALES_QUOTATIONS,
        enabled: true,
        updatedAt: new Date('2026-01-01'),
      });

      const result = await service.setEnabled(FAKE_DB, SCHEMA, FEATURE_KEYS.SALES_QUOTATIONS, true);

      expect(result).toMatchObject({ enabled: true, grantedByPlan: true });
    });
  });
});
