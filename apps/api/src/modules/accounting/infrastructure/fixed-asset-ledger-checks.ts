import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { LedgerCheckRegistry, type LedgerCheckRow, type LedgerCheckSource } from '../../../shared/integrity/ledger-checks';

/**
 * A7 (accounting review): the fixed-asset register against the books. Every asset still held
 * (active / fully depreciated) should sit on its asset account at cost, and its accumulated
 * depreciation account should hold the opening accumulated amount plus every depreciation run.
 * A disposal's entry takes both out, so disposed assets count for nothing. Amounts are in the
 * company currency (the register keeps no other).
 *
 * The purchase of an asset is a manual entry by design (the register does not post it), so the
 * manual lines on these accounts are expected; the page lists them only when the row is off.
 */
@Injectable()
export class FixedAssetLedgerChecks implements LedgerCheckSource, OnModuleInit {
  constructor(private readonly registry: LedgerCheckRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listChecks(db: Kysely<TenantDatabase>): Promise<LedgerCheckRow[]> {
    const assets = await db
      .selectFrom('fixed_assets as a')
      .leftJoin('fixed_asset_depreciations as d', 'd.fixed_asset_id', 'a.id')
      .select([
        'a.id',
        'a.status',
        'a.cost_amount',
        'a.opening_accumulated_amount',
        'a.asset_account_id',
        'a.accumulated_account_id',
        (eb) => eb.fn.coalesce(eb.fn.sum<string>('d.amount'), eb.val('0')).as('depreciated'),
      ])
      .groupBy(['a.id', 'a.status', 'a.cost_amount', 'a.opening_accumulated_amount', 'a.asset_account_id', 'a.accumulated_account_id'])
      .execute();
    if (assets.length === 0) return [];

    const held = assets.filter((a) => a.status !== 'disposed');
    const cost = held.reduce((sum, a) => sum + BigInt(a.cost_amount), 0n);
    const accumulated = held.reduce((sum, a) => sum + BigInt(a.opening_accumulated_amount) + BigInt(a.depreciated), 0n);
    // Disposed assets' accounts stay in: their balance should be back to what the held ones explain.
    const common = { foreignExcluded: 0, lineColumn: null, includesJournalLines: false, link: '/accounting/fixed-assets' } as const;
    return [
      { key: 'fixed_assets_cost', account: { accountIds: assets.map((a) => a.asset_account_id) }, side: 'debit', subledgerMinor: cost, ...common },
      {
        key: 'fixed_assets_depreciation',
        account: { accountIds: assets.map((a) => a.accumulated_account_id) },
        side: 'credit',
        subledgerMinor: accumulated,
        ...common,
      },
    ];
  }
}
