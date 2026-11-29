import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { PurchaseReturnLine, ReturnLot } from '../../domain/purchase-return.entity';

export interface CreatePurchaseReturnLineRow {
  goodsReceiptLineId: string;
  productVariantId: string;
  quantityReturned: number;
  reason: string | null;
  notes: string | null;
  /** Line unit (migration 0079); omitted = base unit, factor 1. */
  unitOfMeasureId?: string | null;
  unitFactor?: number;
  /** Migration 0153: lots / serials picked (line unit). */
  lots?: ReturnLot[];
}

export interface ReturnSourceFilter {
  supplierId: string;
  warehouseId: string;
  purchaseOrderId?: string;
  goodsReceiptId?: string;
  /** Only these items; omitted = every item. */
  productVariantIds?: string[];
}

export interface ReturnSourceRow {
  goodsReceiptLineId: string;
  goodsReceiptId: string;
  receiptNumber: string;
  productVariantId: string;
  receivedBase: number;
  returnedBase: number;
}

export interface PurchaseReturnLineRepository {
  listByPurchaseReturnId(db: Kysely<TenantDatabase>, purchaseReturnId: string): Promise<PurchaseReturnLine[]>;
  create(
    db: Kysely<TenantDatabase>,
    purchaseReturnId: string,
    input: CreatePurchaseReturnLineRow,
  ): Promise<PurchaseReturnLine>;
  /**
   * Sums quantity_returned × unit_factor (BASE units) across every *confirmed* purchase return line
   * for each given goods_receipt_line_id — draft/cancelled returns never
   * count. Missing keys mean "0 returned so far". Same shape as
   * GoodsReceiptLineRepository.sumReceivedBaseQuantityByPurchaseOrderLineIds.
   */
  /**
   * The receipt lines goods can still be returned from (gap #72): confirmed receipts of the supplier in the
   * warehouse (optionally of one order / one receipt), newest receipt first, with what confirmed returns took.
   */
  listReturnSources(db: Kysely<TenantDatabase>, filter: ReturnSourceFilter): Promise<ReturnSourceRow[]>;
  /** A draft's lines, before an edit writes them again (gap #72). */
  deleteByPurchaseReturnId(db: Kysely<TenantDatabase>, purchaseReturnId: string): Promise<void>;
  sumReturnedBaseQuantityByGoodsReceiptLineIds(
    db: Kysely<TenantDatabase>,
    goodsReceiptLineIds: string[],
  ): Promise<Record<string, number>>;
}

export const PURCHASE_RETURN_LINE_REPOSITORY = Symbol('PURCHASE_RETURN_LINE_REPOSITORY');
