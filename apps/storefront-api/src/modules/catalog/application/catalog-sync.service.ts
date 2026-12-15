import { Injectable, Logger } from '@nestjs/common';
import type { SfSyncRunDto } from '@erp-platform/contracts';
import { sql, type Kysely } from 'kysely';
import type { StorefrontTenantDatabase, SyncRunsTable } from '../../../database/tenant/kysely-client';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { DEFAULT_PRICE_LIST, type SourceItem, type StorefrontConnector } from '../../connectors/connector';
import { ConnectorRegistry } from '../../connectors/connector-registry';

type Db = Kysely<StorefrontTenantDatabase>;
type Kind = SyncRunsTable['kind'];
/** A delta starts this long before the last successful run, so a change written during that run is not missed. */
const DELTA_OVERLAP_MS = 5 * 60_000;

/**
 * Copies the source's branches, catalogue and prices into the client's cache (plan §2.2). Sync owns the catalog_*,
 * price_cache and branches rows and never writes item_overrides (the panel's). Nothing is deleted that an order
 * line may point at: rows the source dropped are switched off. Every run is logged in sync_runs.
 */
@Injectable()
export class CatalogSyncService {
  private readonly logger = new Logger(CatalogSyncService.name);

  constructor(
    private readonly connections: StorefrontConnectionManager,
    private readonly connectors: ConnectorRegistry,
  ) {}

  /** Branches, then catalogue, then prices — one at a time per client (advisory lock); returns the runs. */
  async syncAll(tenant: ResolvedTenant): Promise<SfSyncRunDto[] | 'busy'> {
    const db = this.connections.getClient(tenant.schemaName);
    const connector = await this.connectors.forTenant(tenant);
    return db.connection().execute(async (conn) => {
      const lockKey = `storefront-sync:${tenant.schemaName}`;
      const { rows } = await sql<{ locked: boolean }>`SELECT pg_try_advisory_lock(hashtext(${lockKey})) AS locked`.execute(conn);
      if (!rows[0]?.locked) return 'busy';
      try {
        return [
          await this.run(conn, 'branches', () => this.syncBranches(conn, connector)),
          await this.run(conn, 'catalog', (since) => this.syncCatalog(conn, connector, since)),
          await this.run(conn, 'prices', () => this.syncPrices(conn, connector)),
        ];
      } finally {
        await sql`SELECT pg_advisory_unlock(hashtext(${lockKey}))`.execute(conn);
      }
    });
  }

  async recentRuns(tenant: ResolvedTenant): Promise<SfSyncRunDto[]> {
    const rows = await this.connections.getClient(tenant.schemaName).selectFrom('sync_runs').selectAll().orderBy('started_at', 'desc').limit(30).execute();
    return rows.map(toRunDto);
  }

  private async run(db: Db, kind: Kind, work: (since?: Date) => Promise<Record<string, number>>): Promise<SfSyncRunDto> {
    const last = await db
      .selectFrom('sync_runs')
      .select('started_at')
      .where('kind', '=', kind)
      .where('error', 'is', null)
      .where('finished_at', 'is not', null)
      .orderBy('started_at', 'desc')
      .executeTakeFirst();
    const since = last ? new Date(last.started_at.getTime() - DELTA_OVERLAP_MS) : undefined;
    const run = await db.insertInto('sync_runs').values({ kind, finished_at: null, counts: null, error: null }).returning('id').executeTakeFirstOrThrow();
    let counts: Record<string, number> | null = null;
    let error: string | null = null;
    try {
      counts = await work(since);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      this.logger.warn(`[sync] ${kind} failed: ${error}`);
    }
    const row = await db
      .updateTable('sync_runs')
      .set({ finished_at: sql<Date>`now()`, counts: counts === null ? null : JSON.stringify(counts), error })
      .where('id', '=', run.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRunDto(row);
  }

  private async syncBranches(db: Db, connector: StorefrontConnector): Promise<Record<string, number>> {
    const branches = await connector.listBranches();
    await db.transaction().execute(async (trx) => {
      for (const b of branches) {
        await trx
          .insertInto('branches')
          .values({ source_id: b.sourceId, name: b.name, active: b.active })
          .onConflict((oc) => oc.column('source_id').doUpdateSet({ name: b.name, active: b.active, synced_at: sql<Date>`now()` }))
          .execute();
      }
      // The list is complete: a branch the source no longer has is switched off.
      const ids = branches.map((b) => b.sourceId);
      let off = trx.updateTable('branches').set({ active: false });
      if (ids.length) off = off.where('source_id', 'not in', ids);
      await off.execute();
    });
    return { branches: branches.length };
  }

  private async syncCatalog(db: Db, connector: StorefrontConnector, since?: Date): Promise<Record<string, number>> {
    const delta = await connector.syncCatalog(since);
    await db.transaction().execute(async (trx) => {
      for (const c of delta.categories) {
        const values = { parent_source_id: c.parentSourceId, name: c.name, active: c.active };
        await trx
          .insertInto('catalog_categories')
          .values({ source_id: c.sourceId, ...values })
          .onConflict((oc) => oc.column('source_id').doUpdateSet({ ...values, synced_at: sql<Date>`now()` }))
          .execute();
      }
      for (const item of delta.items) await this.upsertItem(trx, item);
    });
    return { categories: delta.categories.length, items: delta.items.length };
  }

  private async upsertItem(db: Db, item: SourceItem): Promise<void> {
    const values = {
      category_source_id: item.categorySourceId,
      name: item.name,
      description: item.description,
      image_url: item.imageUrl,
      active: item.active,
      source_updated_at: item.updatedAt,
    };
    const { id: itemId } = await db
      .insertInto('catalog_items')
      .values({ source_id: item.sourceId, ...values })
      .onConflict((oc) => oc.column('source_id').doUpdateSet({ ...values, synced_at: sql<Date>`now()` }))
      .returning('id')
      .executeTakeFirstOrThrow();

    for (const v of item.variants) {
      const vValues = { item_id: itemId, name: v.name, sku: v.sku, barcode: v.barcode, attributes: v.attributes, active: v.active };
      await db
        .insertInto('catalog_variants')
        .values({ source_id: v.sourceId, ...vValues })
        .onConflict((oc) => oc.column('source_id').doUpdateSet({ ...vValues, synced_at: sql<Date>`now()` }))
        .execute();
    }
    const variantIds = item.variants.map((v) => v.sourceId);
    let offVariants = db.updateTable('catalog_variants').set({ active: false }).where('item_id', '=', itemId);
    if (variantIds.length) offVariants = offVariants.where('source_id', 'not in', variantIds);
    await offVariants.execute();

    // Units are keyed by (item, source unit); NULL source unit = the base unit (unique index uses COALESCE).
    await db.updateTable('catalog_units').set({ active: false }).where('item_id', '=', itemId).execute();
    for (const u of item.units) {
      await sql`
        INSERT INTO catalog_units (item_id, source_unit_id, name, factor, is_default, active)
        VALUES (${itemId}, ${u.sourceUnitId}, ${u.name}, ${String(u.factor)}, ${u.isDefault}, TRUE)
        ON CONFLICT (item_id, COALESCE(source_unit_id, ''))
        DO UPDATE SET name = EXCLUDED.name, factor = EXCLUDED.factor, is_default = EXCLUDED.is_default, active = TRUE, synced_at = now()
      `.execute(db);
    }
  }

  /**
   * Refreshes each linked customer's price list from the source (it can change there), then reloads every price list
   * in use plus the source's defaults, in full: a price the source dropped disappears from the cache.
   */
  private async syncPrices(db: Db, connector: StorefrontConnector): Promise<Record<string, number>> {
    const linked = await db.selectFrom('customers').select(['id', 'source_customer_id', 'price_list_ref']).where('source_customer_id', 'is not', null).where('status', 'in', ['active', 'invited']).execute();
    let customersUpdated = 0;
    for (const c of linked) {
      const context = await connector.getCustomerContext(c.source_customer_id!);
      if (context && context.priceListRef !== c.price_list_ref) {
        await db.updateTable('customers').set({ price_list_ref: context.priceListRef, updated_at: sql<Date>`now()` }).where('id', '=', c.id).execute();
        customersUpdated++;
      }
    }

    const refs = await db.selectFrom('customers').select('price_list_ref').distinct().where('price_list_ref', 'is not', null).execute();
    const lists = [DEFAULT_PRICE_LIST, ...refs.map((r) => r.price_list_ref!).filter((r) => r !== DEFAULT_PRICE_LIST)];
    const variants = new Map((await db.selectFrom('catalog_variants').select(['id', 'source_id']).execute()).map((v) => [v.source_id, v.id]));

    let prices = 0;
    for (const ref of lists) prices += await this.writePriceList(db, ref, await connector.syncPrices(ref), variants);
    return { priceLists: lists.length, prices, customersUpdated };
  }

  /**
   * Loads a price list the cache does not hold yet — called when staff link a customer (invite / approve), so their
   * own prices apply from the first quote instead of the default ones until the next sync. A source failure only
   * logs: the next sync brings the list.
   */
  async loadPriceListIfMissing(tenant: ResolvedTenant, ref: string | null): Promise<void> {
    if (!ref || ref === DEFAULT_PRICE_LIST) return;
    const db = this.connections.getClient(tenant.schemaName);
    if (await db.selectFrom('price_cache').select('variant_id').where('price_list_ref', '=', ref).limit(1).executeTakeFirst()) return;
    try {
      const rows = await (await this.connectors.forTenant(tenant)).syncPrices(ref);
      const variants = new Map((await db.selectFrom('catalog_variants').select(['id', 'source_id']).execute()).map((v) => [v.source_id, v.id]));
      await this.writePriceList(db, ref, rows, variants);
    } catch (err) {
      this.logger.warn(`${tenant.schemaName}: price list ${ref} not loaded on link (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  /** Replaces one price list in the cache with the source's rows; returns how many were written. */
  private async writePriceList(db: Db, ref: string, rows: Awaited<ReturnType<StorefrontConnector['syncPrices']>>, variants: Map<string, string>): Promise<number> {
    let prices = 0;
    await db.transaction().execute(async (trx) => {
      const started = (await sql<{ now: Date }>`SELECT now() AS now`.execute(trx)).rows[0].now;
      for (const p of rows) {
        const variantId = variants.get(p.variantSourceId);
        if (!variantId) continue; // not synced yet; the next catalogue run brings it
        await sql`
          INSERT INTO price_cache (price_list_ref, variant_id, source_unit_id, amount_minor, currency)
          VALUES (${ref}, ${variantId}, ${p.sourceUnitId}, ${p.price.toMinorUnits().toString()}, ${p.price.currency})
          ON CONFLICT (price_list_ref, variant_id, COALESCE(source_unit_id, ''))
          DO UPDATE SET amount_minor = EXCLUDED.amount_minor, currency = EXCLUDED.currency, synced_at = now()
        `.execute(trx);
        prices++;
      }
      // now() is the transaction's start time, so every row written above has synced_at = started.
      await trx.deleteFrom('price_cache').where('price_list_ref', '=', ref).where('synced_at', '<', started).execute();
    });
    return prices;
  }
}

function toRunDto(r: { id: string; kind: Kind; started_at: Date; finished_at: Date | null; counts: unknown; error: string | null }): SfSyncRunDto {
  return { id: r.id, kind: r.kind, startedAt: r.started_at, finishedAt: r.finished_at, counts: (r.counts as Record<string, number> | null) ?? null, error: r.error };
}
