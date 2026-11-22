import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors';
import type { JournalEntriesService } from './journal-entries.service';
import { FixedAssetsService, describeDepreciationError, planDepreciation } from './fixed-assets.service';

type Row = Parameters<typeof planDepreciation>[0][number];

function asset(id: string, start = '2026-01-01'): Row {
  return {
    id,
    code: id.toUpperCase(),
    name: `أصل ${id}`,
    status: 'active',
    cost_amount: '1200',
    salvage_amount: '0',
    opening_accumulated_amount: '0',
    useful_life_months: 12,
    depreciation_start: start,
    expense_account_id: `exp-${id}`,
    accumulated_account_id: `acc-${id}`,
    cost_center_id: null,
  } as unknown as Row;
}

/** Only the assets query and the "fully depreciated" update touch db directly; the rest is stubbed. */
function fakeDb(assets: Row[]) {
  const chain = {
    selectAll: () => chain,
    where: () => chain,
    set: () => chain,
    execute: async () => assets,
  };
  return { selectFrom: () => chain, updateTable: () => chain } as unknown as Kysely<TenantDatabase>;
}

function makeService(assets: Row[], failing: (periodEnd: string, assetIds: string[]) => boolean) {
  const service = new FixedAssetsService({} as JournalEntriesService);
  const posted: { periodEnd: string; assetIds: string[] }[] = [];
  const internals = service as unknown as Record<string, unknown>;
  internals.depreciationTotals = jest.fn().mockResolvedValue(new Map());
  internals.postDepreciationMonth = jest.fn(async (_db: unknown, periodEnd: string, shares: { asset: Row }[]) => {
    const assetIds = shares.map((s) => s.asset.id);
    if (failing(periodEnd, assetIds)) {
      throw new BusinessRuleError('inactive', { code: 'CHART_OF_ACCOUNT.INACTIVE', params: { code: '5', name: 'x' } });
    }
    posted.push({ periodEnd, assetIds });
  });
  const recorded = jest.fn().mockResolvedValue(undefined);
  internals.recordDepreciationErrors = recorded;
  return { service, posted, recorded, db: fakeDb(assets) };
}

describe('planDepreciation', () => {
  it('plans every whole month after the last depreciated one, per asset', () => {
    const plan = planDepreciation([asset('a'), asset('b', '2026-02-01')], new Map(), '2026-03-31');
    expect([...plan.keys()].sort()).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    expect(plan.get('2026-01-31')!.map((s) => s.asset.id)).toEqual(['a']);
    expect(plan.get('2026-03-31')!.map((s) => [s.asset.id, s.amount])).toEqual([['a', 100n], ['b', 100n]]);
  });
});

describe('FixedAssetsService.runDepreciation resilience', () => {
  it('one failing asset does not stop the others: the month is retried asset by asset', async () => {
    // Asset b's account is broken: every entry that includes it fails.
    const { service, posted, recorded, db } = makeService([asset('a'), asset('b'), asset('c')], (_p, ids) => ids.includes('b'));

    const result = await service.runDepreciation(db, '2026-02-28');

    expect(result).toEqual({ assets: 2, entries: 3, totalMinorUnits: '400', failed: 1 });
    expect(posted).toEqual([
      { periodEnd: '2026-01-31', assetIds: ['a'] },
      { periodEnd: '2026-01-31', assetIds: ['c'] },
      // b already failed: February is one entry for the others, b's later month waits for January.
      { periodEnd: '2026-02-28', assetIds: ['a', 'c'] },
    ]);
    const [, postedIds, failures] = recorded.mock.calls[0] as [unknown, Set<string>, Map<string, unknown>];
    expect([...postedIds].sort()).toEqual(['a', 'c']);
    expect([...failures.keys()]).toEqual(['b']);
  });

  it('a month failing for everyone records each asset and stops nothing else from running', async () => {
    const { service, recorded, db } = makeService([asset('a'), asset('b')], (periodEnd) => periodEnd === '2026-01-31');
    const result = await service.runDepreciation(db, '2026-02-28');
    expect(result.failed).toBe(2);
    expect(result.entries).toBe(0); // their February waits for January
    const [, , failures] = recorded.mock.calls[0] as [unknown, Set<string>, Map<string, unknown>];
    expect([...failures.keys()].sort()).toEqual(['a', 'b']);
  });

  it('posts one entry per month when nothing fails', async () => {
    const { service, posted, db } = makeService([asset('a'), asset('b')], () => false);
    const result = await service.runDepreciation(db, '2026-02-28');
    expect(result).toEqual({ assets: 2, entries: 2, totalMinorUnits: '400', failed: 0 });
    expect(posted.map((p) => p.assetIds)).toEqual([['a', 'b'], ['a', 'b']]);
  });
});

describe('describeDepreciationError', () => {
  it('keeps a plain error message', () => {
    expect(describeDepreciationError(new Error('boom'))).toBe('boom');
  });

  it('adds the code of a coded domain error', () => {
    const text = describeDepreciationError(new BusinessRuleError('x', { code: 'CHART_OF_ACCOUNT.INACTIVE', params: { code: '5', name: 'م' } }));
    expect(text).toContain('[CHART_OF_ACCOUNT.INACTIVE]');
  });
});
