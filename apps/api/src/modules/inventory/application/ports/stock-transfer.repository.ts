import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type {
  DispatchedPiece,
  StockTransfer,
  StockTransferLine,
  StockTransferStatus,
  TransferLotRequest,
} from '../../domain/stock-transfer.entity';

export interface StockTransferLineRow {
  productVariantId: string;
  quantity: number;
  unitOfMeasureId: string | null;
  unitFactor: number;
  lots: TransferLotRequest[];
  notes: string | null;
}

export interface StockTransferListFilter {
  status?: StockTransferStatus;
  warehouseId?: string;
  /** Migration 0158: only loads into this van / into any van. */
  toWarehouseId?: string;
  toVansOnly?: boolean;
}

/** The paged list's own filters (gap #59), besides status / date / branch / search. */
export interface StockTransferPageFilter extends StockTransferListFilter {
  fromWarehouseId?: string;
  /** Only transfers still in transit this many days after their dispatch (W7: «late only»). */
  lateAfterDays?: number;
}

export type StockTransferListRow = StockTransfer & { fromWarehouseName: string; toWarehouseName: string };

export interface StockTransferRepository {
  list(db: Kysely<TenantDatabase>, filter: StockTransferListFilter): Promise<StockTransfer[]>;
  /** One page, newest first, branch-limited on either side (gap #59). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    filter: StockTransferPageFilter,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<StockTransferListRow>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<StockTransfer | null>;
  /** Row-locks the transfer for the rest of the transaction (no double dispatch / receipt). */
  lockForUpdate(db: Kysely<TenantDatabase>, id: string): Promise<void>;
  create(
    db: Kysely<TenantDatabase>,
    input: {
      transferNumber: string;
      fromWarehouseId: string;
      fromLocationId: string;
      toWarehouseId: string;
      toLocationId: string;
      transferDate: string | null;
      notes: string | null;
      createdBy: string | null;
    },
  ): Promise<StockTransfer>;
  updateHeader(
    db: Kysely<TenantDatabase>,
    id: string,
    input: Partial<{
      fromWarehouseId: string;
      fromLocationId: string;
      toWarehouseId: string;
      toLocationId: string;
      transferDate: string;
      notes: string | null;
    }>,
  ): Promise<StockTransfer | null>;
  setStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: StockTransferStatus,
    actor: { userId: string | null; step: 'dispatched' | 'received' | 'cancelled' },
  ): Promise<StockTransfer | null>;
  delete(db: Kysely<TenantDatabase>, id: string): Promise<void>;
  listLines(db: Kysely<TenantDatabase>, transferId: string): Promise<StockTransferLine[]>;
  replaceLines(db: Kysely<TenantDatabase>, transferId: string, lines: StockTransferLineRow[]): Promise<void>;
  /** Stamps what each line dispatched (pieces and value), every line of a document in one statement (W3). */
  setDispatchedMany(
    db: Kysely<TenantDatabase>,
    updates: readonly {
      lineId: string;
      pieces: DispatchedPiece[];
      value: { amountMinorUnits: string; currency: string } | null;
    }[],
  ): Promise<void>;
  /** The quantity each line received, every line of a document in one statement (W3). */
  setReceivedQuantities(db: Kysely<TenantDatabase>, updates: readonly { lineId: string; quantity: number }[]): Promise<void>;
  /** Value of every dispatched-but-not-received transfer line, per destination warehouse. */
  inTransitValue(
    db: Kysely<TenantDatabase>,
  ): Promise<{ toWarehouseId: string; currency: string; valueMinorUnits: string; transfers: number }[]>;
  /**
   * W7: dispatched transfers waiting for the receiving warehouse — into the scope's branches, vans left out (the rep
   * receives his own loads) — and how many of them are still in transit `lateAfterDays` after their dispatch.
   */
  awaitingReceipt(db: Kysely<TenantDatabase>, scope: ListScope, lateAfterDays: number): Promise<{ waiting: number; late: number }>;
}

export const STOCK_TRANSFER_REPOSITORY = Symbol('STOCK_TRANSFER_REPOSITORY');
