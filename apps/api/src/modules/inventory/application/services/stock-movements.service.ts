import { localIsoDate } from '../../../../shared/time/local-date';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { STOCK_LEVEL_REPOSITORY, type StockLevelRepository } from '../ports/stock-level.repository';
import {
  STOCK_MOVEMENT_REPOSITORY,
  type StockMovementListFilter,
  type StockMovementListRow,
  type StockMovementPageFilter,
  type StockMovementRepository,
  type CreateStockMovementRow,
} from '../ports/stock-movement.repository';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import {
  WAREHOUSE_LOCATION_REPOSITORY,
  type WarehouseLocationRepository,
} from '../ports/warehouse-location.repository';
import { PRODUCT_REPOSITORY, type ProductRepository } from '../ports/product.repository';
import { PRODUCT_VARIANT_REPOSITORY, type ProductVariantRepository } from '../ports/product-variant.repository';
import { PRODUCT_UNIT_REPOSITORY, type ProductUnitRepository } from '../ports/product-unit.repository';
import {
  STOCK_LOT_REPOSITORY,
  type ExpiringLotRow,
  type LotQuantityMoved,
  type StockLotRepository,
} from '../ports/stock-lot.repository';
import { UnitsOfMeasureService } from './units-of-measure.service';
import type { StockLevel } from '../../domain/stock-level.entity';
import type { StockLotWithLevels } from '../../domain/stock-lot.entity';
import type { Product } from '../../domain/product.entity';
import type {
  RecordStockMovementInput,
  StockMovement,
  StockMovementType,
  TransferStockInput,
  TransferStockResult,
} from '../../domain/stock-movement.entity';
import { BusinessRuleError } from '../errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { withTransaction } from '../../../../database/tenant/transaction.util';

interface IncomingParams {
  productVariantId: string;
  locationId: string;
  movementType: Extract<StockMovementType, 'in' | 'adjustment_increase' | 'transfer_in'>;
  quantity: number;
  unitCost?: Money;
  /** Exact value of the whole incoming movement (overrides unitCost × quantity for the stock value). */
  totalCost?: Money;
  product: Product;
  /** 'in'/'adjustment_increase' on a lot-tracked product: the lot to receive into (created if new). */
  lotNumber?: string;
  expiryDate?: Date | null;
  /** 'transfer_in' on a lot-tracked product: the existing lot being relocated (never creates a new lot). */
  lotId?: string;
  referenceType?: string | null;
  referenceId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  movementDate?: string | null;
}

/** One leg of a document-driven transfer (recordTransferLeg / recordTransferLegs). */
export interface TransferLegInput {
  direction: 'out' | 'in';
  productVariantId: string;
  locationId: string;
  /** Base units. */
  quantity: number;
  lotId?: string | null;
  /** 'in' only: the value arriving (required). */
  totalCost?: Money;
  referenceType: string;
  referenceId: string;
  notes?: string | null;
  createdBy?: string | null;
  /** YYYY-MM-DD; defaults to today. */
  movementDate?: string | null;
  /**
   * 'out' legs only: record a plain 'out' (a delivery leaving the company) instead of 'transfer_out'. Same costing —
   * applyOutgoing() treats both alike; only the movement type differs (W4: deliveries ride this batched path).
   */
  outgoingType?: 'out';
}

interface OutgoingParams {
  productVariantId: string;
  locationId: string;
  movementType: Extract<StockMovementType, 'out' | 'adjustment_decrease' | 'transfer_out'>;
  quantity: number;
  product: Product;
  /** Consume from this specific lot instead of FIFO-by-expiry across all lots at the location. */
  lotId?: string;
  referenceType?: string | null;
  referenceId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  movementDate?: string | null;
}

/**
 * Owns the real domain rules Inventory's schema has invariants for
 * (CLAUDE.md §2.1 — Inventory is not in the "strong aggregate" list, but
 * "no negative stock" plus weighted-average valuation are still real
 * domain rules that don't belong in a controller or a plain-CRUD repository):
 *
 *  - Weighted-average costing (master doc §16.3): every 'in' movement
 *    recalculates a (variant, location) stock_levels row's average_cost
 *    from the incoming quantity/cost; 'out' movements never change it —
 *    they just consume at the current average.
 *  - No negative stock: an outgoing movement larger than quantity_on_hand
 *    is rejected (BusinessRuleError -> 422), never allowed to go negative.
 *  - A transfer between two locations (same warehouse or different ones —
 *    "same warehouse" is no longer special-cased now that locations exist,
 *    see 2026-08-28's storage-locations addition) is a single atomic pair
 *    ('transfer_out' + 'transfer_in') that carries the source location's
 *    current average cost across to the destination, rather than letting
 *    a caller assert an arbitrary transfer price.
 *  - Lot/serial tracking (2026-08-28) runs alongside the above, not
 *    instead of it: a lot/serial-tracked product still gets the exact same
 *    (variant, location) weighted-average bookkeeping in stock_levels —
 *    lot tracking is a physical FIFO-by-expiry picking concern
 *    (stock_lots/stock_lot_levels), deliberately decoupled from the
 *    costing method used for valuation. Outgoing movements default to
 *    consuming the earliest-expiring lot(s) first unless a specific lot
 *    is requested; a movement whose FIFO selection had to span more than
 *    one lot keeps a single stock_movements row (quantity only), with the
 *    per-lot breakdown recorded in stock_lot_consumptions.
 */
@Injectable()
export class StockMovementsService {
  constructor(
    @Inject(STOCK_LEVEL_REPOSITORY) private readonly stockLevels: StockLevelRepository,
    @Inject(STOCK_MOVEMENT_REPOSITORY) private readonly movements: StockMovementRepository,
    @Inject(WAREHOUSE_LOCATION_REPOSITORY) private readonly locations: WarehouseLocationRepository,
    @Inject(PRODUCT_VARIANT_REPOSITORY) private readonly productVariants: ProductVariantRepository,
    @Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
    @Inject(STOCK_LOT_REPOSITORY) private readonly stockLots: StockLotRepository,
    private readonly unitsOfMeasure: UnitsOfMeasureService,
    // Optional so tests that build the service by hand keep working; Nest always provides it.
    @Optional() @Inject(PRODUCT_UNIT_REPOSITORY) private readonly productUnits?: ProductUnitRepository,
  ) {}

  list(
    db: Kysely<TenantDatabase>,
    filter?: StockMovementListFilter,
  ): Promise<StockMovement[]> {
    return this.movements.list(db, filter);
  }

  /** One page of the movements ledger (gap #59): type tabs, filters, the user's branches in SQL. */
  page(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    filter: StockMovementPageFilter,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<StockMovementListRow>> {
    return this.movements.listPage(db, filters, filter, scope, paging);
  }

  listStockLevels(
    db: Kysely<TenantDatabase>,
    filter?: { warehouseId?: string; locationId?: string; productVariantId?: string; productId?: string; belowReorderPoint?: boolean },
  ): Promise<StockLevel[]> {
    return this.stockLevels.list(db, filter);
  }

  /** Lots/serials for one product variant, oldest expiry first, with their per-location quantities. */
  listLots(db: Kysely<TenantDatabase>, productVariantId: string): Promise<StockLotWithLevels[]> {
    return this.stockLots.listByVariantId(db, productVariantId);
  }

  /**
   * Pre-locks every variant a multi-line document is about to move, in a
   * stable order, so two documents sharing variants can't deadlock by
   * locking them line-by-line in different orders. `db` must be the
   * document's own transaction; recordMovement() re-acquiring a lock the
   * same transaction already holds is a no-op.
   */
  lockVariants(trx: Kysely<TenantDatabase>, productVariantIds: readonly string[]): Promise<void> {
    return this.stockLevels.lockVariants(trx, productVariantIds);
  }

  /**
   * The subset of these variants that are stock items. Service items
   * (labour, delivery, a printing service…) appear on sales/purchase
   * documents but never move inventory, so document listeners drop their
   * lines before recording movements.
   */
  async stockItemVariantIds(db: Kysely<TenantDatabase>, productVariantIds: readonly string[]): Promise<Set<string>> {
    const result = new Set<string>();
    if (productVariantIds.length === 0) return result;
    // One query for every product (W4), not one per line.
    for (const [id, product] of await this.resolveProducts(db, [...new Set(productVariantIds)])) {
      if (product.itemType !== 'service') result.add(id);
    }
    return result;
  }

  /**
   * Idempotency guard for document listeners: the outbox dispatcher
   * redelivers an event whenever any listener on it throws, so a document
   * whose movements already exist must not be applied a second time.
   */
  hasMovementsForReference(db: Kysely<TenantDatabase>, referenceType: string, referenceId: string): Promise<boolean> {
    return this.movements.existsForReference(db, referenceType, referenceId);
  }

  async setReorderPoint(
    db: Kysely<TenantDatabase>,
    stockLevelId: string,
    reorderPoint: number | null,
  ): Promise<StockLevel> {
    const updated = await this.stockLevels.setReorderPoint(db, stockLevelId, reorderPoint);
    if (!updated) throw entityNotFound('STOCK_LEVEL', stockLevelId);
    return updated;
  }

  async recordMovement(db: Kysely<TenantDatabase>, input: RecordStockMovementInput): Promise<StockMovement> {
    if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
      throw new BusinessRuleError('Stock movement quantity must be a positive number.', {
        code: 'STOCK_MOVEMENT.QUANTITY_MUST_BE_POSITIVE',
      });
    }

    if (input.unitCost?.isNegative()) {
      throw new BusinessRuleError('A stock movement unit cost cannot be negative.', {
        code: 'STOCK_MOVEMENT.UNIT_COST_NEGATIVE',
      });
    }

    // withTransaction joins a caller-owned transaction (document listeners
    // apply every line of a document atomically) instead of calling
    // trx.transaction(), which Kysely rejects outright.
    return withTransaction(db, async (trx) => {
      await this.stockLevels.lockVariants(trx, [input.productVariantId]);
      const product = await this.resolveProduct(trx, input.productVariantId);
      this.assertStockItem(product);
      const { quantity, unitCost } = await this.resolveBaseUnitQuantityAndCost(
        trx,
        product,
        input.unitOfMeasureId,
        input.quantity,
        input.unitCost,
      );

      switch (input.movementType) {
        case 'in':
          if (!unitCost) {
            throw new BusinessRuleError('An incoming ("in") stock movement requires a unit cost.', {
              code: 'STOCK_MOVEMENT.INCOMING_REQUIRES_UNIT_COST',
            });
          }
          return this.applyIncoming(trx, { ...input, movementType: 'in', quantity, unitCost, product });
        case 'adjustment_increase':
          return this.applyIncoming(trx, { ...input, movementType: 'adjustment_increase', quantity, unitCost, product });
        case 'out':
        case 'adjustment_decrease':
          return this.applyOutgoing(trx, { ...input, movementType: input.movementType, quantity, product });
        default: {
          const exhaustiveCheck: never = input.movementType;
          throw new BusinessRuleError(`Unsupported stock movement type "${exhaustiveCheck as string}".`, {
            code: 'STOCK_MOVEMENT.UNSUPPORTED_TYPE',
            params: { type: exhaustiveCheck as string },
          });
        }
      }
    });
  }

  /**
   * Splits an outgoing document line of a lot/serial-tracked variant into
   * one piece per lot, so the caller records one movement per lot (each
   * stamped with its stock_lot_id — exact traceability, and serials issue
   * one unit per movement as recordMovement requires). Returns null for an
   * untracked variant: the caller records a single plain movement.
   *
   *  - `requested` lots (typed on the document) are honoured exactly and
   *    must add up to the quantity;
   *  - otherwise FEFO: `preferredLotIds` first (a purchase return takes back
   *    the lots its goods receipt brought in), then earliest expiry;
   *  - `blockExpired` (sales deliveries) refuses expired lots and skips them
   *    in FEFO. Purchase returns pass false — sending expired stock back to
   *    the supplier is exactly what should be allowed.
   */
  async planOutgoingLots(
    trx: Kysely<TenantDatabase>,
    input: {
      productVariantId: string;
      locationId: string;
      quantity: number;
      requested?: { lotNumber: string; quantity: number }[];
      preferredLotIds?: string[];
      blockExpired: boolean;
    },
  ): Promise<{ lotId: string; quantity: number }[] | null> {
    const product = await this.resolveProduct(trx, input.productVariantId);
    const requested = input.requested ?? [];
    if (product.trackingType === 'none' || product.itemType === 'service') {
      if (requested.length > 0) {
        throw new BusinessRuleError(`"${product.name}" is not lot/serial-tracked, so its line must not carry lots.`, {
          code: 'STOCK_MOVEMENT.LOTS_NOT_TRACKED',
          params: { name: product.name },
        });
      }
      return null;
    }

    if (requested.length > 0) {
      const total = requested.reduce((sum, lot) => sum + lot.quantity, 0);
      if (Math.abs(total - input.quantity) > 1e-6) {
        throw new BusinessRuleError(
          `The lots chosen for "${product.name}" add up to ${total}, but the line quantity is ${input.quantity}.`,
          {
            code: 'STOCK_MOVEMENT.LOTS_QUANTITY_MISMATCH',
            params: { name: product.name, total, quantity: input.quantity },
          },
        );
      }
      const pieces: { lotId: string; quantity: number }[] = [];
      for (const lot of requested) {
        const found = await this.stockLots.findByVariantAndLotNumber(trx, input.productVariantId, lot.lotNumber.trim());
        if (!found) {
          throw new BusinessRuleError(`Lot "${lot.lotNumber}" does not exist for "${product.name}".`, {
            code: 'STOCK_MOVEMENT.LOT_NOT_FOUND',
            params: { lotNumber: lot.lotNumber, name: product.name },
          });
        }
        if (input.blockExpired && (await this.stockLots.isExpired(trx, found.id))) {
          throw new BusinessRuleError(`Lot "${lot.lotNumber}" of "${product.name}" has expired and cannot be sold.`, {
            code: 'STOCK_MOVEMENT.LOT_EXPIRED',
            params: { lotNumber: lot.lotNumber, name: product.name },
          });
        }
        if (product.trackingType === 'serial') {
          if (lot.quantity !== 1) {
            throw new BusinessRuleError(
              'Serial-tracked products must be issued exactly one unit (quantity = 1) per movement.',
              { code: 'STOCK_MOVEMENT.SERIAL_ISSUE_QTY_MUST_BE_ONE' },
            );
          }
        }
        const existing = pieces.find((piece) => piece.lotId === found.id);
        if (existing) existing.quantity += lot.quantity;
        else pieces.push({ lotId: found.id, quantity: lot.quantity });
      }
      return pieces;
    }

    const available = await this.stockLots.listAvailableForFifo(trx, input.productVariantId, input.locationId, {
      excludeExpired: input.blockExpired,
    });
    const preferred = input.preferredLotIds ?? [];
    const ordered = [
      ...preferred.flatMap((id) => available.filter((lot) => lot.stockLotId === id)),
      ...available.filter((lot) => !preferred.includes(lot.stockLotId)),
    ];
    const totalAvailable = ordered.reduce((sum, lot) => sum + lot.quantityAvailable, 0);
    if (totalAvailable + 1e-9 < input.quantity) {
      if (input.blockExpired) {
        const all = await this.stockLots.listAvailableForFifo(trx, input.productVariantId, input.locationId);
        const expired = all.reduce((sum, lot) => sum + lot.quantityAvailable, 0) - totalAvailable;
        if (expired > 0) {
          throw new BusinessRuleError(
            `Only ${totalAvailable} of "${product.name}" is unexpired (${expired} more is expired); requested ${input.quantity}.`,
            {
              code: 'STOCK_MOVEMENT.INSUFFICIENT_UNEXPIRED_STOCK',
              params: { name: product.name, requested: input.quantity, available: totalAvailable, expired },
            },
          );
        }
      }
      throw new BusinessRuleError(
        `Insufficient lot-tracked stock: requested ${input.quantity}, only ${totalAvailable} available across all lots at this location.`,
        {
          code: 'STOCK_MOVEMENT.INSUFFICIENT_LOT_TRACKED_STOCK',
          params: { requested: input.quantity, available: totalAvailable },
        },
      );
    }
    const pieces: { lotId: string; quantity: number }[] = [];
    let remaining = input.quantity;
    for (const lot of ordered) {
      if (remaining <= 1e-9) break;
      const take = Math.min(lot.quantityAvailable, remaining);
      if (product.trackingType === 'serial') {
        // A serial lot holds one unit; still split defensively into ones.
        for (let i = 0; i < take; i += 1) pieces.push({ lotId: lot.stockLotId, quantity: 1 });
      } else {
        pieces.push({ lotId: lot.stockLotId, quantity: take });
      }
      remaining -= take;
    }
    return pieces;
  }

  /** Average per-base-unit cost a document moved a variant at (e.g. a delivery's COGS), or null. */
  async unitCostOfReference(
    db: Kysely<TenantDatabase>,
    referenceType: string,
    referenceId: string,
    productVariantId: string,
  ): Promise<Money | null> {
    const sum = await this.movements.sumForReference(db, referenceType, referenceId, productVariantId);
    if (!sum) return null;
    return Money.fromMinorUnits(sum.totalCostMinorUnits, sum.currency).divideByQuantity(sum.quantity);
  }

  /** Lot number → lot id for one variant's lots; numbers with no lot are left out. */
  async lotIdsByNumber(db: Kysely<TenantDatabase>, productVariantId: string, lotNumbers: readonly string[]): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    for (const lotNumber of new Set(lotNumbers)) {
      const lot = await this.stockLots.findByVariantAndLotNumber(db, productVariantId, lotNumber.trim());
      if (lot) ids.set(lotNumber, lot.id);
    }
    return ids;
  }

  /** Lot id → lot number. */
  async lotNumbersById(db: Kysely<TenantDatabase>, lotIds: readonly string[]): Promise<Map<string, string>> {
    const numbers = new Map<string, string>();
    for (const id of new Set(lotIds)) {
      const lot = await this.stockLots.findById(db, id);
      if (lot) numbers.set(id, lot.lotNumber);
    }
    return numbers;
  }

  /** See StockLotRepository.lotsMovedByReference. */
  lotsMovedByReference(
    db: Kysely<TenantDatabase>,
    referenceType: string,
    referenceId: string,
    productVariantId: string,
  ): Promise<LotQuantityMoved[]> {
    return this.stockLots.lotsMovedByReference(db, referenceType, referenceId, productVariantId);
  }

  /** Whether a variant is lot/serial-tracked (and a stock item). */
  async trackingTypeOf(db: Kysely<TenantDatabase>, productVariantId: string): Promise<'none' | 'lot' | 'serial'> {
    const product = await this.resolveProduct(db, productVariantId);
    return product.itemType === 'service' ? 'none' : product.trackingType;
  }

  /** Near-expiry report: lots on hand expiring within `withinDays` days (expired ones included). */
  listExpiringLots(db: Kysely<TenantDatabase>, withinDays: number): Promise<ExpiringLotRow[]> {
    const until = localIsoDate(new Date(Date.now() + withinDays * 86_400_000));
    return this.stockLots.listExpiring(db, until);
  }

  private assertStockItem(product: Product): void {
    if (product.itemType === 'service') {
      throw new BusinessRuleError(`"${product.name}" is a service item and has no stock.`, {
        code: 'STOCK_MOVEMENT.SERVICE_ITEM',
        params: { name: product.name },
      });
    }
  }

  private async resolveProduct(trx: Kysely<TenantDatabase>, productVariantId: string): Promise<Product> {
    const variant = await this.productVariants.findById(trx, productVariantId);
    if (!variant) throw entityNotFound('PRODUCT_VARIANT', productVariantId);
    const product = await this.products.findById(trx, variant.productId);
    if (!product) throw entityNotFound('PRODUCT', variant.productId);
    return product;
  }

  /**
   * Converts a caller-supplied quantity/cost expressed in a purchase/sale
   * unit (e.g. "box") to the product's own (base) unit of measure (e.g.
   * "piece") — stock_levels/stock_movements always persist in the
   * product's own unit. A no-op when `unitOfMeasureId` is omitted or
   * already matches the product's unit.
   */
  private async resolveBaseUnitQuantityAndCost(
    trx: Kysely<TenantDatabase>,
    product: Product,
    unitOfMeasureId: string | undefined,
    quantity: number,
    unitCost: Money | undefined,
  ): Promise<{ quantity: number; unitCost: Money | undefined }> {
    if (!unitOfMeasureId || unitOfMeasureId === product.unitOfMeasureId) return { quantity, unitCost };

    // The product's own pack unit (a carton of 12 for this item) wins over a
    // global unit conversion.
    const productUnit = this.productUnits
      ? (await this.productUnits.listByProductId(trx, product.id)).find((unit) => unit.unitOfMeasureId === unitOfMeasureId)
      : undefined;
    if (productUnit) {
      return {
        quantity: Math.round(quantity * productUnit.factor * 10_000) / 10_000,
        unitCost: unitCost ? unitCost.divideByQuantity(productUnit.factor) : undefined,
      };
    }

    const convertedQuantity = await this.unitsOfMeasure.convert(trx, unitOfMeasureId, product.unitOfMeasureId, quantity);
    const convertedUnitCost = unitCost
      ? unitCost.multiplyByQuantity(quantity).divideByQuantity(convertedQuantity)
      : undefined;

    return { quantity: convertedQuantity, unitCost: convertedUnitCost };
  }

  /**
   * An instant, same-transaction move between two locations (no in-transit step, no journal entry).
   * Internal only: its old HTTP route `POST /stock/transfers` was removed (gap #31) — users move stock
   * between warehouses with a transfer document (dispatch → receive).
   */
  async transferStock(db: Kysely<TenantDatabase>, input: TransferStockInput): Promise<TransferStockResult> {
    if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
      throw new BusinessRuleError('Stock transfer quantity must be a positive number.', {
        code: 'STOCK_MOVEMENT.TRANSFER_QUANTITY_MUST_BE_POSITIVE',
      });
    }
    if (input.fromLocationId === input.toLocationId) {
      throw new BusinessRuleError('Cannot transfer stock to the same location.', {
        code: 'STOCK_MOVEMENT.TRANSFER_SAME_LOCATION',
      });
    }

    return withTransaction(db, async (trx) => {
      await this.stockLevels.lockVariants(trx, [input.productVariantId]);
      const product = await this.resolveProduct(trx, input.productVariantId);
      this.assertStockItem(product);
      if (product.trackingType !== 'none' && !input.lotId) {
        throw new BusinessRuleError(
          'Transferring a lot/serial-tracked product requires specifying which lot (lotId) to transfer.',
          { code: 'STOCK_MOVEMENT.TRANSFER_REQUIRES_LOT_ID' },
        );
      }

      const transferOut = await this.applyOutgoing(trx, {
        productVariantId: input.productVariantId,
        locationId: input.fromLocationId,
        movementType: 'transfer_out',
        quantity: input.quantity,
        product,
        lotId: input.lotId,
        notes: input.notes,
        createdBy: input.createdBy,
        movementDate: input.movementDate,
      });

      const transferIn = await this.applyIncoming(trx, {
        productVariantId: input.productVariantId,
        locationId: input.toLocationId,
        movementType: 'transfer_in',
        quantity: input.quantity,
        unitCost: transferOut.unitCost ?? undefined,
        totalCost: transferOut.totalCost ?? undefined,
        product,
        lotId: input.lotId,
        notes: input.notes,
        createdBy: input.createdBy,
        movementDate: input.movementDate,
      });

      await this.movements.linkRelatedMovement(trx, transferOut.id, transferIn.id);
      await this.movements.linkRelatedMovement(trx, transferIn.id, transferOut.id);

      return {
        transferOut: { ...transferOut, relatedMovementId: transferIn.id },
        transferIn: { ...transferIn, relatedMovementId: transferOut.id },
      };
    });
  }

  /**
   * One leg of a document-driven transfer (the transfer document, 0083):
   * 'out' takes stock from the source at its current value; 'in' puts it
   * at the destination at the exact value that left (the dispatched value
   * is the caller's to carry — it may have spent days in transit). Unlike
   * transferStock(), the two legs can happen in different transactions.
   * `db` must be the document's transaction; variants are locked here.
   */
  async recordTransferLeg(db: Kysely<TenantDatabase>, input: TransferLegInput): Promise<StockMovement> {
    if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
      throw new BusinessRuleError('Stock transfer quantity must be a positive number.', {
        code: 'STOCK_MOVEMENT.TRANSFER_QUANTITY_MUST_BE_POSITIVE',
      });
    }
    return withTransaction(db, async (trx) => {
      await this.stockLevels.lockVariants(trx, [input.productVariantId]);
      const product = await this.resolveProduct(trx, input.productVariantId);
      this.assertStockItem(product);
      const common = {
        productVariantId: input.productVariantId,
        locationId: input.locationId,
        quantity: input.quantity,
        product,
        lotId: input.lotId ?? undefined,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        notes: input.notes,
        createdBy: input.createdBy,
        movementDate: input.movementDate,
      };
      if (input.direction === 'out') return this.applyOutgoing(trx, { ...common, movementType: input.outgoingType ?? 'transfer_out' });
      if (!input.totalCost) {
        throw new BusinessRuleError('An incoming transfer leg needs the value that left the source.', {
          code: 'STOCK_MOVEMENT.INCOMING_REQUIRES_UNIT_COST',
        });
      }
      return this.applyIncoming(trx, {
        ...common,
        movementType: 'transfer_in',
        unitCost: input.totalCost.divideByQuantity(input.quantity),
        totalCost: input.totalCost,
      });
    });
  }

  /**
   * planOutgoingLots() for every line of a document (W3: big transfers / van loads planned one line at a time took
   * ~20 queries a line). Same result as calling it line by line with each line's pieces recorded before the next is
   * planned: lots a line takes are no longer available to the lines after it. FEFO candidates are read in one query
   * per location; hand-picked lots are still looked up one by one.
   */
  async planOutgoingLotsMany(
    trx: Kysely<TenantDatabase>,
    inputs: readonly {
      productVariantId: string;
      locationId: string;
      quantity: number;
      requested?: { lotNumber: string; quantity: number }[];
      preferredLotIds?: string[];
      blockExpired: boolean;
    }[],
  ): Promise<({ lotId: string; quantity: number }[] | null)[]> {
    if (inputs.length === 0) return [];
    const products = await this.resolveProducts(trx, inputs.map((input) => input.productVariantId));
    const tracked = (id: string) => {
      const product = products.get(id)!;
      return product.trackingType !== 'none' && product.itemType !== 'service';
    };
    // Every lot on hand of the tracked variants, per location, in FEFO order; `available` follows what earlier lines take.
    const lots = new Map<string, { stockLotId: string; expired: boolean }[]>();
    const available = new Map<string, number>();
    const locations = new Set(inputs.filter((input) => tracked(input.productVariantId)).map((input) => input.locationId));
    for (const locationId of locations) {
      const ids = inputs.filter((input) => input.locationId === locationId && tracked(input.productVariantId)).map((input) => input.productVariantId);
      for (const row of await this.stockLots.listAvailableForFifoMany(trx, ids, locationId)) {
        const key = `${row.productVariantId}|${locationId}`;
        const list = lots.get(key) ?? [];
        list.push({ stockLotId: row.stockLotId, expired: row.expired });
        lots.set(key, list);
        available.set(`${row.stockLotId}|${locationId}`, row.quantityAvailable);
      }
    }
    const take = (lotId: string, locationId: string, quantity: number) => {
      const key = `${lotId}|${locationId}`;
      if (available.has(key)) available.set(key, roundQuantity(available.get(key)! - quantity));
    };

    const plans: ({ lotId: string; quantity: number }[] | null)[] = [];
    for (const input of inputs) {
      const product = products.get(input.productVariantId)!;
      const requested = input.requested ?? [];
      if (!tracked(input.productVariantId)) {
        if (requested.length > 0) {
          throw new BusinessRuleError(`"${product.name}" is not lot/serial-tracked, so its line must not carry lots.`, {
            code: 'STOCK_MOVEMENT.LOTS_NOT_TRACKED',
            params: { name: product.name },
          });
        }
        plans.push(null);
        continue;
      }
      if (requested.length > 0) {
        const pieces = await this.planOutgoingLots(trx, input);
        for (const piece of pieces ?? []) take(piece.lotId, input.locationId, piece.quantity);
        plans.push(pieces);
        continue;
      }

      const onHand = (lots.get(`${input.productVariantId}|${input.locationId}`) ?? [])
        .map((lot) => ({ ...lot, quantityAvailable: available.get(`${lot.stockLotId}|${input.locationId}`) ?? 0 }))
        .filter((lot) => lot.quantityAvailable > 0);
      const candidates = input.blockExpired ? onHand.filter((lot) => !lot.expired) : onHand;
      const preferred = input.preferredLotIds ?? [];
      const ordered = [
        ...preferred.flatMap((id) => candidates.filter((lot) => lot.stockLotId === id)),
        ...candidates.filter((lot) => !preferred.includes(lot.stockLotId)),
      ];
      const totalAvailable = ordered.reduce((sum, lot) => sum + lot.quantityAvailable, 0);
      if (totalAvailable + 1e-9 < input.quantity) {
        if (input.blockExpired) {
          const expired = onHand.reduce((sum, lot) => sum + lot.quantityAvailable, 0) - totalAvailable;
          if (expired > 0) {
            throw new BusinessRuleError(
              `Only ${totalAvailable} of "${product.name}" is unexpired (${expired} more is expired); requested ${input.quantity}.`,
              {
                code: 'STOCK_MOVEMENT.INSUFFICIENT_UNEXPIRED_STOCK',
                params: { name: product.name, requested: input.quantity, available: totalAvailable, expired },
              },
            );
          }
        }
        throw new BusinessRuleError(
          `Insufficient lot-tracked stock: requested ${input.quantity}, only ${totalAvailable} available across all lots at this location.`,
          {
            code: 'STOCK_MOVEMENT.INSUFFICIENT_LOT_TRACKED_STOCK',
            params: { requested: input.quantity, available: totalAvailable },
          },
        );
      }
      const pieces: { lotId: string; quantity: number }[] = [];
      let remaining = input.quantity;
      for (const lot of ordered) {
        if (remaining <= 1e-9) break;
        const quantity = Math.min(lot.quantityAvailable, remaining);
        if (product.trackingType === 'serial') {
          for (let i = 0; i < quantity; i += 1) pieces.push({ lotId: lot.stockLotId, quantity: 1 });
        } else {
          pieces.push({ lotId: lot.stockLotId, quantity });
        }
        remaining -= quantity;
      }
      for (const piece of pieces) take(piece.lotId, input.locationId, piece.quantity);
      plans.push(pieces);
    }
    return plans;
  }

  /**
   * recordTransferLeg() for many legs (W3): the same movements, values and lot quantities as calling it once per leg
   * in order, in a fixed number of queries — the products, stock levels and lot levels are read once, the costing is
   * worked out in memory leg by leg, and the rows are written in bulk. `db` must be the document's transaction.
   */
  async recordTransferLegs(db: Kysely<TenantDatabase>, legs: readonly TransferLegInput[]): Promise<StockMovement[]> {
    if (legs.length === 0) return [];
    for (const leg of legs) {
      if (!Number.isFinite(leg.quantity) || leg.quantity <= 0) {
        throw new BusinessRuleError('Stock transfer quantity must be a positive number.', {
          code: 'STOCK_MOVEMENT.TRANSFER_QUANTITY_MUST_BE_POSITIVE',
        });
      }
    }
    return withTransaction(db, async (trx) => {
      await this.stockLevels.lockVariants(trx, legs.map((leg) => leg.productVariantId));
      const products = await this.resolveProducts(trx, legs.map((leg) => leg.productVariantId));
      for (const leg of legs) this.assertStockItem(products.get(leg.productVariantId)!);
      // A tracked leg with no lot picks its lots FEFO inside applyOutgoing (or is refused): keep the one-by-one path.
      if (legs.some((leg) => products.get(leg.productVariantId)!.trackingType !== 'none' && !leg.lotId)) {
        const movements: StockMovement[] = [];
        for (const leg of legs) movements.push(await this.recordTransferLeg(trx, leg));
        return movements;
      }

      // The lot a leg moves: only lot/serial-tracked products have one (applyIncoming / applyOutgoing ignore it otherwise).
      const lotOf = (leg: TransferLegInput) => (products.get(leg.productVariantId)!.trackingType === 'none' ? null : leg.lotId!);
      const warehouseOf = new Map<string, string>();
      const levels = new Map<string, { quantityOnHand: number; averageCost: Money; inventoryValue: Money }>();
      const lotLevels = new Map<string, number>();
      for (const locationId of new Set(legs.map((leg) => leg.locationId))) {
        warehouseOf.set(locationId, await this.resolveWarehouseId(trx, locationId));
        const here = legs.filter((leg) => leg.locationId === locationId);
        for (const level of await this.stockLevels.listByVariantsAtLocation(trx, locationId, here.map((leg) => leg.productVariantId))) {
          levels.set(`${level.productVariantId}|${locationId}`, level);
        }
        const lotIds = here.map(lotOf).filter((lotId): lotId is string => lotId !== null);
        for (const level of await this.stockLots.listLevelsAtLocation(trx, locationId, lotIds)) {
          lotLevels.set(`${level.stockLotId}|${locationId}`, level.quantityOnHand);
        }
      }

      const rows: CreateStockMovementRow[] = [];
      for (const leg of legs) {
        const product = products.get(leg.productVariantId)!;
        const warehouseId = warehouseOf.get(leg.locationId)!;
        const key = `${leg.productVariantId}|${leg.locationId}`;
        const current = levels.get(key) ?? null;
        const lotId = lotOf(leg);
        const lotKey = `${lotId}|${leg.locationId}`;
        const common = {
          productVariantId: leg.productVariantId,
          locationId: leg.locationId,
          warehouseId,
          quantity: leg.quantity,
          stockLotId: lotId,
          referenceType: leg.referenceType,
          referenceId: leg.referenceId,
          notes: leg.notes,
          createdBy: leg.createdBy,
          movementDate: leg.movementDate,
        };

        if (leg.direction === 'out') {
          // applyOutgoing() + resolveOutgoingStockLotConsumption() with a lot given.
          if (!current || current.quantityOnHand < leg.quantity) {
            const available = current?.quantityOnHand ?? 0;
            throw new BusinessRuleError(
              `Insufficient stock: requested ${leg.quantity}, only ${available} available at this location.`,
              { code: 'STOCK_MOVEMENT.INSUFFICIENT_STOCK', params: { requested: leg.quantity, available } },
            );
          }
          if (lotId) {
            if (product.trackingType === 'serial' && leg.quantity !== 1) {
              throw new BusinessRuleError(
                'Serial-tracked products must be issued exactly one unit (quantity = 1) per movement.',
                { code: 'STOCK_MOVEMENT.SERIAL_ISSUE_QTY_MUST_BE_ONE' },
              );
            }
            const lotQuantity = lotLevels.get(lotKey);
            if (lotQuantity === undefined || lotQuantity < leg.quantity) {
              const available = lotQuantity ?? 0;
              throw new BusinessRuleError(
                `Insufficient stock in the selected lot: requested ${leg.quantity}, only ${available} available at this location.`,
                { code: 'STOCK_MOVEMENT.INSUFFICIENT_LOT_STOCK', params: { requested: leg.quantity, available } },
              );
            }
            lotLevels.set(lotKey, roundQuantity(lotQuantity - leg.quantity));
          }
          const newQuantity = Math.round((current.quantityOnHand - leg.quantity) * 10_000) / 10_000;
          const outgoingValue =
            newQuantity <= 0 ? current.inventoryValue : proportionOf(current.inventoryValue, leg.quantity, current.quantityOnHand);
          const remainingValue = current.inventoryValue.subtract(outgoingValue);
          const averageCost = newQuantity > 0 ? remainingValue.divideByQuantity(newQuantity) : current.averageCost;
          levels.set(key, {
            quantityOnHand: newQuantity,
            averageCost,
            inventoryValue: newQuantity > 0 ? remainingValue : Money.zero(current.inventoryValue.currency),
          });
          rows.push({
            ...common,
            movementType: leg.outgoingType ?? 'transfer_out',
            unitCost: outgoingValue.divideByQuantity(leg.quantity),
            totalCost: outgoingValue,
            resultingAverageCost: averageCost,
          });
          continue;
        }

        // applyIncoming() + resolveIncomingStockLotId() for 'transfer_in'.
        if (!leg.totalCost) {
          throw new BusinessRuleError('An incoming transfer leg needs the value that left the source.', {
            code: 'STOCK_MOVEMENT.INCOMING_REQUIRES_UNIT_COST',
          });
        }
        const unitCost = leg.totalCost.divideByQuantity(leg.quantity);
        const hasStock = current != null && current.quantityOnHand > 0;
        if (hasStock && current.averageCost.currency !== unitCost.currency) {
          throw new BusinessRuleError(
            `Currency mismatch: existing stock is valued in "${current.averageCost.currency}", movement uses "${unitCost.currency}". Multi-currency valuation is not supported.`,
            {
              code: 'STOCK_MOVEMENT.CURRENCY_MISMATCH',
              params: { existing: current.averageCost.currency, used: unitCost.currency },
            },
          );
        }
        if (lotId) {
          if (product.trackingType === 'serial' && leg.quantity !== 1) {
            throw new BusinessRuleError(
              'Serial-tracked products must be received exactly one unit (quantity = 1) per serial number.',
              { code: 'STOCK_MOVEMENT.SERIAL_RECEIVE_QTY_MUST_BE_ONE' },
            );
          }
          lotLevels.set(lotKey, roundQuantity((lotLevels.get(lotKey) ?? 0) + leg.quantity));
        }
        const previousQuantity = hasStock ? current.quantityOnHand : 0;
        const previousValue = hasStock ? current.inventoryValue : Money.zero(unitCost.currency);
        const incomingValue = leg.totalCost.currency === unitCost.currency ? leg.totalCost : unitCost.multiplyByQuantity(leg.quantity);
        const newQuantity = previousQuantity + leg.quantity;
        const newValue = previousValue.add(incomingValue);
        const newAverageCost = newValue.divideByQuantity(newQuantity);
        levels.set(key, { quantityOnHand: roundQuantity(newQuantity), averageCost: newAverageCost, inventoryValue: newValue });
        rows.push({
          ...common,
          movementType: 'transfer_in',
          unitCost,
          totalCost: incomingValue,
          resultingAverageCost: newAverageCost,
        });
      }

      // Only the final state of each row is written: the steps in between were never visible outside this transaction.
      const levelKeys = new Map(legs.map((leg) => [`${leg.productVariantId}|${leg.locationId}`, leg] as const));
      await this.stockLevels.upsertMany(
        trx,
        [...levelKeys].map(([key, leg]) => {
          const level = levels.get(key)!;
          return {
            productVariantId: leg.productVariantId,
            locationId: leg.locationId,
            warehouseId: warehouseOf.get(leg.locationId)!,
            quantityOnHand: level.quantityOnHand,
            averageCost: level.averageCost,
            inventoryValue: level.inventoryValue,
          };
        }),
      );
      const lotKeys = new Map<string, { stockLotId: string; locationId: string }>();
      for (const leg of legs) {
        const lotId = lotOf(leg);
        if (lotId) lotKeys.set(`${lotId}|${leg.locationId}`, { stockLotId: lotId, locationId: leg.locationId });
      }
      await this.stockLots.upsertLevels(
        trx,
        [...lotKeys].map(([key, lot]) => ({ ...lot, warehouseId: warehouseOf.get(lot.locationId)!, quantityOnHand: lotLevels.get(key)! })),
      );
      return this.movements.createMany(trx, rows);
    });
  }

  private async resolveProducts(trx: Kysely<TenantDatabase>, productVariantIds: readonly string[]): Promise<Map<string, Product>> {
    const found = new Map(
      (await this.products.listByVariantIds(trx, productVariantIds)).map((row) => [row.productVariantId, row.product] as const),
    );
    for (const id of productVariantIds) if (!found.has(id)) throw entityNotFound('PRODUCT_VARIANT', id);
    return found;
  }

  private async resolveWarehouseId(trx: Kysely<TenantDatabase>, locationId: string): Promise<string> {
    const location = await this.locations.findById(trx, locationId);
    if (!location) throw entityNotFound('WAREHOUSE_LOCATION', locationId);
    return location.warehouseId;
  }

  private async applyIncoming(trx: Kysely<TenantDatabase>, params: IncomingParams): Promise<StockMovement> {
    const warehouseId = await this.resolveWarehouseId(trx, params.locationId);
    const current = await this.stockLevels.findByVariantAndLocation(trx, params.productVariantId, params.locationId);

    let unitCost = params.unitCost;
    if (!unitCost) {
      if (!current) {
        throw new BusinessRuleError(
          'A unit cost is required: this variant has no existing stock at this location to fall back on.',
          { code: 'STOCK_MOVEMENT.UNIT_COST_REQUIRED_NO_EXISTING_STOCK' },
        );
      }
      unitCost = current.averageCost;
    }
    // An emptied location carries no value, so it can start over in a new
    // currency instead of being stuck with whatever it was first valued in.
    const hasStock = current != null && current.quantityOnHand > 0;
    if (hasStock && current.averageCost.currency !== unitCost.currency) {
      throw new BusinessRuleError(
        `Currency mismatch: existing stock is valued in "${current.averageCost.currency}", movement uses "${unitCost.currency}". Multi-currency valuation is not supported.`,
        {
          code: 'STOCK_MOVEMENT.CURRENCY_MISMATCH',
          params: { existing: current.averageCost.currency, used: unitCost.currency },
        },
      );
    }

    const stockLotId = await this.resolveIncomingStockLotId(trx, params, warehouseId, unitCost);

    // Value-based weighted average (migration 0081): the location's total
    // value is the source of truth; the per-unit average is derived.
    const previousQuantity = hasStock ? current.quantityOnHand : 0;
    const previousValue = hasStock ? current.inventoryValue : Money.zero(unitCost.currency);
    const incomingValue =
      params.totalCost && params.totalCost.currency === unitCost.currency
        ? params.totalCost
        : unitCost.multiplyByQuantity(params.quantity);
    const newQuantity = previousQuantity + params.quantity;
    const newValue = previousValue.add(incomingValue);
    const newAverageCost = newValue.divideByQuantity(newQuantity);

    await this.stockLevels.upsert(trx, {
      productVariantId: params.productVariantId,
      locationId: params.locationId,
      warehouseId,
      quantityOnHand: newQuantity,
      averageCost: newAverageCost,
      inventoryValue: newValue,
    });

    return this.movements.create(trx, {
      productVariantId: params.productVariantId,
      locationId: params.locationId,
      warehouseId,
      movementType: params.movementType,
      quantity: params.quantity,
      unitCost,
      totalCost: incomingValue,
      resultingAverageCost: newAverageCost,
      stockLotId,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      notes: params.notes,
      createdBy: params.createdBy,
      movementDate: params.movementDate,
    });
  }

  /** Handles the lot/serial side-bookkeeping for an incoming movement; returns null for a non-tracked product. */
  private async resolveIncomingStockLotId(
    trx: Kysely<TenantDatabase>,
    params: IncomingParams,
    warehouseId: string,
    unitCost: Money,
  ): Promise<string | null> {
    if (params.product.trackingType === 'none') return null;

    if (params.product.trackingType === 'serial' && params.quantity !== 1) {
      throw new BusinessRuleError(
        'Serial-tracked products must be received exactly one unit (quantity = 1) per serial number.',
        { code: 'STOCK_MOVEMENT.SERIAL_RECEIVE_QTY_MUST_BE_ONE' },
      );
    }

    let stockLotId: string;
    if (params.movementType === 'transfer_in') {
      if (!params.lotId) {
        throw new BusinessRuleError(
          'Transferring a lot/serial-tracked product requires specifying which lot (lotId) to transfer.',
          { code: 'STOCK_MOVEMENT.TRANSFER_REQUIRES_LOT_ID' },
        );
      }
      stockLotId = params.lotId;
    } else {
      const trackingLabel = params.product.trackingType === 'serial' ? 'serial number' : 'lot number';
      const trackingLabelAr = params.product.trackingType === 'serial' ? 'رقم تسلسلي' : 'رقم دفعة';
      if (!params.lotNumber) {
        throw new BusinessRuleError(
          `This product is ${params.product.trackingType}-tracked: a ${trackingLabel} is required.`,
          { code: 'STOCK_MOVEMENT.TRACKING_LABEL_REQUIRED', params: { trackingLabel: trackingLabelAr } },
        );
      }
      const existingLot = await this.stockLots.findByVariantAndLotNumber(trx, params.productVariantId, params.lotNumber);
      if (
        existingLot &&
        params.product.trackingType === 'serial' &&
        (await this.stockLots.totalQuantityOnHand(trx, existingLot.id)) > 0
      ) {
        throw new BusinessRuleError(`Serial number "${params.lotNumber}" is already in stock.`, {
          code: 'STOCK_MOVEMENT.SERIAL_ALREADY_IN_STOCK',
          params: { serialNumber: params.lotNumber },
        });
      }
      const lot =
        existingLot ??
        (await this.stockLots.createLot(trx, {
          productVariantId: params.productVariantId,
          lotNumber: params.lotNumber,
          expiryDate: params.expiryDate ?? null,
          unitCost,
        }));
      stockLotId = lot.id;
    }

    const currentLotLevel = await this.stockLots.findLevel(trx, stockLotId, params.locationId);
    await this.stockLots.upsertLevel(trx, {
      stockLotId,
      locationId: params.locationId,
      warehouseId,
      quantityOnHand: (currentLotLevel?.quantityOnHand ?? 0) + params.quantity,
    });

    return stockLotId;
  }

  private async applyOutgoing(trx: Kysely<TenantDatabase>, params: OutgoingParams): Promise<StockMovement> {
    const warehouseId = await this.resolveWarehouseId(trx, params.locationId);
    const current = await this.stockLevels.findByVariantAndLocation(trx, params.productVariantId, params.locationId);
    if (!current || current.quantityOnHand < params.quantity) {
      const available = current?.quantityOnHand ?? 0;
      throw new BusinessRuleError(
        `Insufficient stock: requested ${params.quantity}, only ${available} available at this location.`,
        { code: 'STOCK_MOVEMENT.INSUFFICIENT_STOCK', params: { requested: params.quantity, available } },
      );
    }

    const { stockLotId, multiLotConsumptions } = await this.resolveOutgoingStockLotConsumption(trx, params, warehouseId);

    const newQuantity = Math.round((current.quantityOnHand - params.quantity) * 10_000) / 10_000;
    // The value leaving is the exact share of the location's value (rounded
    // once); emptying the location takes whatever value is left, so stock
    // value never drifts from zero through rounding.
    const outgoingValue =
      newQuantity <= 0
        ? current.inventoryValue
        : proportionOf(current.inventoryValue, params.quantity, current.quantityOnHand);
    const remainingValue = current.inventoryValue.subtract(outgoingValue);
    const averageCost = newQuantity > 0 ? remainingValue.divideByQuantity(newQuantity) : current.averageCost;

    await this.stockLevels.upsert(trx, {
      productVariantId: params.productVariantId,
      locationId: params.locationId,
      warehouseId,
      quantityOnHand: newQuantity,
      averageCost,
      inventoryValue: newQuantity > 0 ? remainingValue : Money.zero(current.inventoryValue.currency),
    });

    const movement = await this.movements.create(trx, {
      productVariantId: params.productVariantId,
      locationId: params.locationId,
      warehouseId,
      movementType: params.movementType,
      quantity: params.quantity,
      unitCost: outgoingValue.divideByQuantity(params.quantity),
      totalCost: outgoingValue,
      resultingAverageCost: averageCost,
      stockLotId,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      notes: params.notes,
      createdBy: params.createdBy,
      movementDate: params.movementDate,
    });

    for (const consumption of multiLotConsumptions) {
      await this.stockLots.createConsumption(trx, {
        stockMovementId: movement.id,
        stockLotId: consumption.stockLotId,
        quantity: consumption.quantity,
      });
    }

    return movement;
  }

  /**
   * Handles the lot/serial side-bookkeeping for an outgoing movement.
   * Returns the single lot to stamp on the movement row (or null for a
   * non-tracked product, or when the FIFO selection spanned more than one
   * lot — in which case `multiLotConsumptions` carries the breakdown for
   * the caller to persist once the movement row exists).
   */
  private async resolveOutgoingStockLotConsumption(
    trx: Kysely<TenantDatabase>,
    params: OutgoingParams,
    warehouseId: string,
  ): Promise<{ stockLotId: string | null; multiLotConsumptions: { stockLotId: string; quantity: number }[] }> {
    if (params.product.trackingType === 'none') return { stockLotId: null, multiLotConsumptions: [] };

    if (params.product.trackingType === 'serial' && params.quantity !== 1) {
      throw new BusinessRuleError(
        'Serial-tracked products must be issued exactly one unit (quantity = 1) per movement.',
        { code: 'STOCK_MOVEMENT.SERIAL_ISSUE_QTY_MUST_BE_ONE' },
      );
    }

    if (params.lotId) {
      const level = await this.stockLots.findLevel(trx, params.lotId, params.locationId);
      if (!level || level.quantityOnHand < params.quantity) {
        const available = level?.quantityOnHand ?? 0;
        throw new BusinessRuleError(
          `Insufficient stock in the selected lot: requested ${params.quantity}, only ${available} available at this location.`,
          { code: 'STOCK_MOVEMENT.INSUFFICIENT_LOT_STOCK', params: { requested: params.quantity, available } },
        );
      }
      await this.stockLots.upsertLevel(trx, {
        stockLotId: params.lotId,
        locationId: params.locationId,
        warehouseId,
        quantityOnHand: level.quantityOnHand - params.quantity,
      });
      return { stockLotId: params.lotId, multiLotConsumptions: [] };
    }

    const availableLots = await this.stockLots.listAvailableForFifo(trx, params.productVariantId, params.locationId);
    const totalAvailable = availableLots.reduce((sum, lot) => sum + lot.quantityAvailable, 0);
    if (totalAvailable < params.quantity) {
      throw new BusinessRuleError(
        `Insufficient lot-tracked stock: requested ${params.quantity}, only ${totalAvailable} available across all lots at this location.`,
        {
          code: 'STOCK_MOVEMENT.INSUFFICIENT_LOT_TRACKED_STOCK',
          params: { requested: params.quantity, available: totalAvailable },
        },
      );
    }

    let remaining = params.quantity;
    const consumed: { stockLotId: string; quantity: number }[] = [];
    for (const lot of availableLots) {
      if (remaining <= 0) break;
      const take = Math.min(lot.quantityAvailable, remaining);
      await this.stockLots.upsertLevel(trx, {
        stockLotId: lot.stockLotId,
        locationId: params.locationId,
        warehouseId,
        quantityOnHand: lot.quantityAvailable - take,
      });
      consumed.push({ stockLotId: lot.stockLotId, quantity: take });
      remaining -= take;
    }

    if (consumed.length === 1) {
      return { stockLotId: consumed[0].stockLotId, multiLotConsumptions: [] };
    }
    return { stockLotId: null, multiLotConsumptions: consumed };
  }
}

/** A quantity as a NUMERIC(18, 4) column stores it — what the next read of the row would see. */
function roundQuantity(quantity: number): number {
  return Math.round(quantity * 10_000) / 10_000;
}

/** value × part / whole, in minor units, rounded half-up once (quantities kept to 4 decimals). */
function proportionOf(value: Money, part: number, whole: number): Money {
  const partScaled = BigInt(Math.round(part * 10_000));
  const wholeScaled = BigInt(Math.round(whole * 10_000));
  if (wholeScaled === 0n) return value;
  const minor = value.toMinorUnits();
  const negative = minor < 0n;
  const numerator = (negative ? -minor : minor) * partScaled;
  const rounded = (numerator * 2n + wholeScaled) / (wholeScaled * 2n);
  return Money.fromMinorUnits(negative ? -rounded : rounded, value.currency);
}
