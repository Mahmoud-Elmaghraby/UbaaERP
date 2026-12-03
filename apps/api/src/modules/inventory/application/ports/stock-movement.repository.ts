import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { StockMovementType, StockMovement } from '../../domain/stock-movement.entity';
import type { Money } from '@erp-platform/shared-kernel';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

export interface CreateStockMovementRow {
  productVariantId: string;
  locationId: string;
  warehouseId: string;
  movementType: StockMovement['movementType'];
  quantity: number;
  unitCost: Money | null;
  totalCost?: Money | null;
  resultingAverageCost: Money;
  referenceType?: string | null;
  referenceId?: string | null;
  relatedMovementId?: string | null;
  stockLotId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  /** YYYY-MM-DD; defaults to today. */
  movementDate?: string | null;
}

export interface StockMovementRepository {
  list(
    db: Kysely<TenantDatabase>,
    filter?: StockMovementListFilter,
  ): Promise<StockMovement[]>;
  /**
   * One page of the movements ledger (gap #59), newest first by business date: the tabs are the movement types,
   * the user's branches (by the warehouse's branch) are applied in SQL. Each row carries the item's name / SKU.
   */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    filter: StockMovementPageFilter,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<StockMovementListRow>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<StockMovement | null>;
  /** Inserted inside the same transaction as the StockLevelRepository.upsert() it accompanies. */
  create(db: Kysely<TenantDatabase>, input: CreateStockMovementRow): Promise<StockMovement>;
  /** create() for many rows in a few statements (W3); returned in the input order. */
  createMany(db: Kysely<TenantDatabase>, inputs: readonly CreateStockMovementRow[]): Promise<StockMovement[]>;
  /** Sets related_movement_id after both legs of a transfer exist (they reference each other). */
  /** True when any movement already carries this (reference_type, reference_id) — the document was already applied. */
  existsForReference(db: Kysely<TenantDatabase>, referenceType: string, referenceId: string): Promise<boolean>;
  /** Σ quantity and Σ total cost of one variant's movements for a document (null when it has none). */
  sumForReference(
    db: Kysely<TenantDatabase>,
    referenceType: string,
    referenceId: string,
    productVariantId: string,
  ): Promise<{ quantity: number; totalCostMinorUnits: bigint; currency: string } | null>;
  linkRelatedMovement(db: Kysely<TenantDatabase>, id: string, relatedMovementId: string): Promise<void>;
  /** Where some documents' movements of one variant landed: Σ quantity per location. */
  quantityByLocationForReferences(
    db: Kysely<TenantDatabase>,
    referenceType: string,
    referenceIds: readonly string[],
    productVariantId: string,
  ): Promise<{ locationId: string; warehouseId: string; quantity: number }[]>;
}

export interface StockMovementListFilter {
  productVariantId?: string;
  warehouseId?: string;
  locationId?: string;
  movementTypes?: StockMovementType[];
  /** Inclusive lower bound on movement_date (YYYY-MM-DD). */
  fromDate?: string;
  /** Inclusive upper bound on movement_date (YYYY-MM-DD). */
  toDate?: string;
}

/** The paged ledger's own filters, besides type tab / date / branch / search. */
export interface StockMovementPageFilter {
  productVariantId?: string;
  warehouseId?: string;
  locationId?: string;
  movementTypes?: StockMovementType[];
}

export interface StockMovementListRow extends StockMovement {
  productName: string;
  sku: string;
}

export const STOCK_MOVEMENT_REPOSITORY = Symbol('STOCK_MOVEMENT_REPOSITORY');
