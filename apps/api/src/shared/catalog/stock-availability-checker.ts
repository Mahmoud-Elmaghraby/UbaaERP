import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors/domain-errors';
import { localIsoDate } from '../time/local-date';

export interface StockNeedLine {
  productVariantId: string;
  /** In the product's base unit. */
  quantity: number;
  /** Specific lots picked (base-unit quantities); empty/absent = any lot (FEFO). */
  lots?: { lotNumber: string; quantity: number }[];
}

interface Shortage {
  productVariantId: string;
  /** Lot/serial tracked — a quick stock add would need lot numbers, so the UI doesn't offer it. */
  tracked: boolean;
  name: string;
  requested: number;
  available: number;
  lotNumber?: string;
  reason: 'insufficient' | 'lot_missing' | 'lot_expired';
}

const EPSILON = 1e-6;
const round = (value: number) => Math.round(value * 10_000) / 10_000;

/**
 * Up-front stock check for documents that take stock out (deliveries —
 * incl. POS and invoices that deliver — and purchase returns), run inside
 * the confirming transaction so the user gets a clear refusal on the spot
 * instead of a confirmed document whose stock movement later fails in the
 * background (inventory audit 2026-10, step 1 follow-up).
 *
 * A read of Inventory's stock tables at the warehouse's DEFAULT location —
 * the location the Inventory listeners move stock at. It does not move stock
 * and does not replace Inventory's own check.
 *
 * Gap #42 / #32: stock leaves through the outbox AFTER the document commits,
 * so two sales seconds apart could both pass on the same last units. Inside a
 * transaction the check now (1) takes the same per-item advisory locks the
 * stock engine takes, so concurrent checks of an item run one after the other,
 * and (2) subtracts what confirmed deliveries / purchase returns of this
 * warehouse still waiting in the outbox are about to take out.
 */
@Injectable()
export class StockAvailabilityChecker {
  async assertAvailable(
    db: Kysely<TenantDatabase>,
    warehouseId: string,
    lines: readonly StockNeedLine[],
    options: { blockExpired: boolean; errorCode: string; locationId?: string },
  ): Promise<void> {
    const shortages = await this.findShortages(db, warehouseId, lines, options.blockExpired, options.locationId);
    if (shortages.length === 0) return;
    const details = shortages
      .map((shortage) => {
        if (shortage.reason === 'lot_missing')
          return `"${shortage.name}": الدفعة ${shortage.lotNumber} غير موجودة في المخزن`;
        if (shortage.reason === 'lot_expired')
          return `"${shortage.name}": الدفعة ${shortage.lotNumber} منتهية الصلاحية`;
        return `"${shortage.name}"${shortage.lotNumber ? ` (دفعة ${shortage.lotNumber})` : ''}: المطلوب ${shortage.requested}، المتاح ${shortage.available}`;
      })
      .join('؛ ');
    throw new BusinessRuleError(`Not enough stock: ${JSON.stringify(shortages)}`, {
      code: options.errorCode,
      params: { details },
      // Lets the UI offer "add stock" for plain shortages (not lots / expiry).
      data: {
        warehouseId,
        shortages: shortages
          .filter((s) => s.reason === 'insufficient' && !s.tracked)
          .map((s) => ({ productVariantId: s.productVariantId, name: s.name, requested: s.requested, available: s.available })),
      },
    });
  }

  /**
   * The lots each line takes when none were picked (gap #85): soonest expiry first (no expiry last), then the oldest
   * lot — the same order Inventory's FEFO uses — skipping expired lots when `blockExpired`, and leaving out what
   * documents still waiting in the outbox and the earlier lines of this one take. Call it right after
   * assertAvailable() in the same transaction (it holds the item locks), and send the result to Inventory as picked
   * lots, so the document says exactly which lots left. Untracked items, services and lines with picked lots get
   * no entry. Base-unit quantities.
   */
  async planLots(
    db: Kysely<TenantDatabase>,
    warehouseId: string,
    lines: readonly StockNeedLine[],
    options: { blockExpired: boolean },
  ): Promise<Map<number, { lotNumber: string; quantity: number }[]>> {
    const plan = new Map<number, { lotNumber: string; quantity: number }[]>();
    const variantIds = [...new Set(lines.map((line) => line.productVariantId))];
    if (variantIds.length === 0) return plan;
    const tracked = await db
      .selectFrom('product_variants')
      .innerJoin('products', 'products.id', 'product_variants.product_id')
      .select('product_variants.id as id')
      .where('product_variants.id', 'in', variantIds)
      .where('products.tracking_type', '<>', 'none')
      .where('products.item_type', '<>', 'service')
      .execute();
    const trackedIds = new Set(tracked.map((row) => row.id));
    const needed = lines.some((line) => trackedIds.has(line.productVariantId) && !(line.lots?.length));
    if (!needed) return plan;

    const defaultLocation = await db
      .selectFrom('warehouse_locations')
      .select('id')
      .where('warehouse_id', '=', warehouseId)
      .where('code', '=', 'DEFAULT')
      .executeTakeFirst();
    if (!defaultLocation) return plan;
    const ids = [...trackedIds];
    const lotRows = await db
      .selectFrom('stock_lots')
      .innerJoin('stock_lot_levels', (join) =>
        join.onRef('stock_lot_levels.stock_lot_id', '=', 'stock_lots.id').on('stock_lot_levels.location_id', '=', defaultLocation.id),
      )
      .select([
        'stock_lots.product_variant_id as variant_id',
        'stock_lots.lot_number as lot_number',
        sql<boolean>`stock_lots.expiry_date IS NOT NULL AND stock_lots.expiry_date < ${localIsoDate()}::date`.as('expired'),
        'stock_lot_levels.quantity_on_hand as quantity',
      ])
      .where('stock_lots.product_variant_id', 'in', ids)
      .where('stock_lot_levels.quantity_on_hand', '>', '0')
      .orderBy('stock_lots.expiry_date', 'asc')
      .orderBy('stock_lots.created_at', 'asc')
      .execute();
    const pending = await this.pendingOutgoingDetail(db, warehouseId, ids);

    // What each lot still has: on hand − named pending − this document's picked lots; then unnamed pending, FEFO.
    const left = new Map<string, { lotNumber: string; quantity: number; expired: boolean }[]>();
    for (const variantId of ids) {
      const lots = lotRows
        .filter((row) => row.variant_id === variantId)
        .map((row) => ({
          lotNumber: row.lot_number,
          expired: Boolean(row.expired),
          quantity: Number(row.quantity) - (pending.byLot.get(`${variantId}|${row.lot_number}`) ?? 0),
        }));
      for (const line of lines) {
        if (line.productVariantId !== variantId) continue;
        for (const lot of line.lots ?? []) {
          const found = lots.find((candidate) => candidate.lotNumber === lot.lotNumber);
          if (found) found.quantity -= lot.quantity;
        }
      }
      let unnamed = pending.unlotted.get(variantId) ?? 0;
      for (const lot of lots) {
        if (unnamed <= EPSILON) break;
        if (options.blockExpired && lot.expired) continue;
        const take = Math.min(Math.max(lot.quantity, 0), unnamed);
        lot.quantity -= take;
        unnamed -= take;
      }
      left.set(variantId, lots);
    }

    for (const [index, line] of lines.entries()) {
      if (!trackedIds.has(line.productVariantId) || line.lots?.length) continue;
      const lots = left.get(line.productVariantId) ?? [];
      const picked: { lotNumber: string; quantity: number }[] = [];
      let need = line.quantity;
      for (const lot of lots) {
        if (need <= EPSILON) break;
        if ((options.blockExpired && lot.expired) || lot.quantity <= EPSILON) continue;
        const take = round(Math.min(lot.quantity, need));
        picked.push({ lotNumber: lot.lotNumber, quantity: take });
        lot.quantity = round(lot.quantity - take);
        need = round(need - take);
      }
      // A shortfall was already refused by assertAvailable(); anything left is for Inventory to report.
      if (picked.length > 0) plan.set(index, picked);
    }
    return plan;
  }

  async findShortages(
    db: Kysely<TenantDatabase>,
    warehouseId: string,
    lines: readonly StockNeedLine[],
    blockExpired: boolean,
    /** A specific location of the warehouse; default = its DEFAULT location. */
    locationId?: string,
  ): Promise<Shortage[]> {
    const variantIds = [...new Set(lines.map((line) => line.productVariantId))];
    if (variantIds.length === 0) return [];

    if (db.isTransaction) {
      // Same keys and sorted order as KyselyStockLevelRepository.lockVariants (no deadlock with it), in one round
      // trip (W3): the ordered sub-select is never flattened, so the locks are taken row by row in that order.
      const keys = [...variantIds].sort().map((id) => `stock:${id}`);
      await sql`select pg_advisory_xact_lock(hashtextextended(k, 0)) from (select k from unnest(${keys}::text[]) as k order by k) ordered`.execute(db);
    }

    const defaultLocation = await db
      .selectFrom('warehouse_locations')
      .select('id')
      .where('warehouse_id', '=', warehouseId)
      .where('code', '=', 'DEFAULT')
      .executeTakeFirst();
    const location = locationId ? { id: locationId } : defaultLocation;
    if (!location) return []; // Inventory reports the missing location itself.
    // Outgoing stock already promised by committed documents whose movement hasn't run yet.
    const pendingDetail =
      location.id === defaultLocation?.id ? await this.pendingOutgoingDetail(db, warehouseId, variantIds) : null;
    const pending = pendingDetail?.byVariant ?? new Map<string, number>();

    const products = await db
      .selectFrom('product_variants')
      .innerJoin('products', 'products.id', 'product_variants.product_id')
      .select([
        'product_variants.id as id',
        'products.name as name',
        'products.item_type as item_type',
        'products.tracking_type as tracking_type',
      ])
      .where('product_variants.id', 'in', variantIds)
      .execute();
    const productById = new Map(products.map((row) => [row.id, row]));

    const levels = await db
      .selectFrom('stock_levels')
      .select(['product_variant_id', 'quantity_on_hand'])
      .where('location_id', '=', location.id)
      .where('product_variant_id', 'in', variantIds)
      .execute();
    const onHand = new Map(levels.map((row) => [row.product_variant_id, Number(row.quantity_on_hand)]));

    const lotRows = await db
      .selectFrom('stock_lots')
      .leftJoin('stock_lot_levels', (join) =>
        join
          .onRef('stock_lot_levels.stock_lot_id', '=', 'stock_lots.id')
          .on('stock_lot_levels.location_id', '=', location.id),
      )
      .select([
        'stock_lots.product_variant_id as variant_id',
        'stock_lots.lot_number as lot_number',
        sql<boolean>`stock_lots.expiry_date IS NOT NULL AND stock_lots.expiry_date < ${localIsoDate()}::date`.as('expired'),
        sql<string>`COALESCE(stock_lot_levels.quantity_on_hand, 0)`.as('quantity'),
      ])
      .where('stock_lots.product_variant_id', 'in', variantIds)
      .execute();

    const needByVariant = new Map<string, number>();
    const needByLot = new Map<string, { variantId: string; lotNumber: string; quantity: number }>();
    for (const line of lines) {
      needByVariant.set(line.productVariantId, (needByVariant.get(line.productVariantId) ?? 0) + line.quantity);
      for (const lot of line.lots ?? []) {
        const key = `${line.productVariantId}|${lot.lotNumber}`;
        const entry = needByLot.get(key) ?? { variantId: line.productVariantId, lotNumber: lot.lotNumber, quantity: 0 };
        entry.quantity += lot.quantity;
        needByLot.set(key, entry);
      }
    }

    const shortages: Shortage[] = [];
    for (const [variantId, need] of needByVariant) {
      const product = productById.get(variantId);
      if (!product || product.item_type === 'service') continue;
      const name = product.name;
      const promised = pending.get(variantId) ?? 0;
      if (product.tracking_type === 'none') {
        const available = (onHand.get(variantId) ?? 0) - promised;
        if (available + EPSILON < need)
          shortages.push({ productVariantId: variantId, tracked: product.tracking_type !== 'none', name, requested: round(need), available: round(available), reason: 'insufficient' });
        continue;
      }
      const variantLots = lotRows.filter((row) => row.variant_id === variantId);
      const usable = variantLots
        .filter((row) => !(blockExpired && row.expired))
        .reduce((sum, row) => sum + Number(row.quantity), -promised);
      if (usable + EPSILON < need) {
        shortages.push({ productVariantId: variantId, tracked: product.tracking_type !== 'none', name, requested: round(need), available: round(usable), reason: 'insufficient' });
        continue;
      }
      for (const picked of needByLot.values()) {
        if (picked.variantId !== variantId) continue;
        const lot = variantLots.find((row) => row.lot_number === picked.lotNumber);
        if (!lot) {
          shortages.push({
            productVariantId: variantId,
            tracked: true,
            name,
            requested: picked.quantity,
            available: 0,
            lotNumber: picked.lotNumber,
            reason: 'lot_missing',
          });
        } else if (blockExpired && lot.expired) {
          shortages.push({
            productVariantId: variantId,
            tracked: true,
            name,
            requested: picked.quantity,
            available: 0,
            lotNumber: picked.lotNumber,
            reason: 'lot_expired',
          });
        } else if (Number(lot.quantity) - (pendingDetail?.byLot.get(`${variantId}|${picked.lotNumber}`) ?? 0) + EPSILON < picked.quantity) {
          shortages.push({
            productVariantId: variantId,
            tracked: true,
            name,
            requested: round(picked.quantity),
            available: round(Number(lot.quantity) - (pendingDetail?.byLot.get(`${variantId}|${picked.lotNumber}`) ?? 0)),
            lotNumber: picked.lotNumber,
            reason: 'insufficient',
          });
        }
      }
    }
    return shortages;
  }

  /**
   * What unprocessed outbox events will take out of this warehouse: per item, and per item + lot for the lines that
   * name their lots (every delivery since gap #85, picked purchase-return lots); the rest is per item only.
   */
  private async pendingOutgoingDetail(
    db: Kysely<TenantDatabase>,
    warehouseId: string,
    variantIds: string[],
  ): Promise<{ byVariant: Map<string, number>; byLot: Map<string, number>; unlotted: Map<string, number> }> {
    const rows = await db
      .selectFrom('outbox_events')
      .select('payload')
      .where('event_type', 'in', ['sales.delivery.confirmed', 'purchases.purchase_return.confirmed'])
      .where('status', '<>', 'processed')
      .where(sql<boolean>`payload->'metadata'->>'warehouseId' = ${warehouseId}`)
      // An event whose stock movement Inventory already committed (it is being marked processed, or another listener of
      // it failed and it waits for a retry) is in the stock levels already: counting it again refused sales with stock
      // on the shelf (simulation 2026-12-02: "requested 12, available -24" on a van holding 24). The item locks taken
      // above and by the listener make this read consistent. Looked up through the (variant, warehouse) index.
      .where(
        sql<boolean>`NOT EXISTS (
          SELECT 1 FROM stock_movements m
           WHERE m.product_variant_id = (outbox_events.payload->'metadata'->'lines'->0->>'productVariantId')::uuid
             AND m.warehouse_id = ${warehouseId}
             AND m.reference_type = CASE outbox_events.event_type WHEN 'sales.delivery.confirmed' THEN 'delivery' ELSE 'purchase_return' END
             AND m.reference_id = (outbox_events.payload->>'entityId')::uuid
        )`,
      )
      .execute();
    const wanted = new Set(variantIds);
    const byVariant = new Map<string, number>();
    const byLot = new Map<string, number>();
    const unlotted = new Map<string, number>();
    type PendingLine = { productVariantId: string; quantity: number; lots?: { lotNumber: string; quantity: number }[] };
    for (const row of rows) {
      const lines = (row.payload as { metadata?: { lines?: PendingLine[] } })?.metadata?.lines ?? [];
      for (const line of lines) {
        if (!wanted.has(line.productVariantId)) continue;
        const quantity = Number(line.quantity || 0);
        byVariant.set(line.productVariantId, (byVariant.get(line.productVariantId) ?? 0) + quantity);
        const lots = line.lots ?? [];
        if (lots.length === 0) {
          unlotted.set(line.productVariantId, (unlotted.get(line.productVariantId) ?? 0) + quantity);
          continue;
        }
        for (const lot of lots) {
          const key = `${line.productVariantId}|${lot.lotNumber}`;
          byLot.set(key, (byLot.get(key) ?? 0) + Number(lot.quantity || 0));
        }
      }
    }
    return { byVariant, byLot, unlotted };
  }
}
