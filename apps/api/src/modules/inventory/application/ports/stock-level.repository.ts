import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { StockLevel } from '../../domain/stock-level.entity';
import type { Money } from '@erp-platform/shared-kernel';

export interface StockLevelRepository {
  list(
    db: Kysely<TenantDatabase>,
    filter?: { warehouseId?: string; locationId?: string; productVariantId?: string; productId?: string; belowReorderPoint?: boolean },
  ): Promise<StockLevel[]>;
  findByVariantAndLocation(
    db: Kysely<TenantDatabase>,
    productVariantId: string,
    locationId: string,
  ): Promise<StockLevel | null>;
  /**
   * Creates the (variant, location) row on first use, or updates
   * quantity/average cost on an existing one — always inside the same
   * transaction as the stock_movements insert that caused the change
   * (StockMovementsService owns that transaction boundary). warehouseId
   * is denormalized from the location, for warehouse-level rollup queries.
   */
  upsert(
    db: Kysely<TenantDatabase>,
    input: {
      productVariantId: string;
      locationId: string;
      warehouseId: string;
      quantityOnHand: number;
      averageCost: Money;
      inventoryValue: Money;
    },
  ): Promise<StockLevel>;
  /** The rows of these variants at one location — one query for a whole document (W3). */
  listByVariantsAtLocation(
    db: Kysely<TenantDatabase>,
    locationId: string,
    productVariantIds: readonly string[],
  ): Promise<StockLevel[]>;
  /** upsert() for many rows in one statement (W3); each (variant, location) at most once. */
  upsertMany(
    db: Kysely<TenantDatabase>,
    inputs: readonly {
      productVariantId: string;
      locationId: string;
      warehouseId: string;
      quantityOnHand: number;
      averageCost: Money;
      inventoryValue: Money;
    }[],
  ): Promise<void>;
  /**
   * Serializes stock changes per product variant for the rest of the
   * caller's transaction (inventory audit 2026-10, C1). Every movement
   * reads the current balance, recalculates quantity/average cost and
   * writes an absolute value back — without this, two concurrent
   * movements on the same variant lose an update or oversell. Locks are
   * taken in a stable (sorted) order so multi-line documents can't
   * deadlock against each other; they're released at commit/rollback.
   * Must be called on a transaction.
   */
  lockVariants(db: Kysely<TenantDatabase>, productVariantIds: readonly string[]): Promise<void>;
  setReorderPoint(db: Kysely<TenantDatabase>, id: string, reorderPoint: number | null): Promise<StockLevel | null>;
}

export const STOCK_LEVEL_REPOSITORY = Symbol('STOCK_LEVEL_REPOSITORY');
