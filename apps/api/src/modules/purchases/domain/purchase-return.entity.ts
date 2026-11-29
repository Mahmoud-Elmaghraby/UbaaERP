/**
 * Purchase Return (master doc §10, step 3 — Purchases, Stage 6; the
 * second approved research-pass addition). Records goods physically
 * sent back to a supplier after a confirmed goods receipt — see
 * migration 0036's class comment for why this is deliberately scoped to
 * the physical/operational return, not a financial debit note.
 */
export type PurchaseReturnStatus = 'draft' | 'confirmed' | 'cancelled';
export type PurchaseReturnSourceLocation = 'stock' | 'damaged';

export interface PurchaseReturnLine {
  id: string;
  purchaseReturnId: string;
  goodsReceiptLineId: string;
  productVariantId: string;
  quantityReturned: number;
  reason: string | null;
  notes: string | null;
  createdAt: Date;
  /** Unit the line is in (null = product base unit) and base units per 1 of it — migration 0079. */
  unitOfMeasureId: string | null;
  unitFactor: number;
  /** Migration 0153 (gap #72): lots / serials picked, in the line's unit; empty = Inventory picks. */
  lots: ReturnLot[];
}

/** One lot / serial number taken out on a return line (line unit). */
export interface ReturnLot {
  lotNumber: string;
  quantity: number;
}

export interface PurchaseReturn {
  /** Migration 0130: the branch it belongs to. */
  branchId: string | null;
  id: string;
  returnNumber: string;
  /** Set only when every line comes from this one receipt (migration 0153). */
  goodsReceiptId: string | null;
  /** Migration 0153 (gap #72): the supplier and the warehouse the goods leave from. */
  supplierId: string;
  warehouseId: string;
  /** The invoice the return was made from, if any. */
  sourcePurchaseInvoiceId: string | null;
  /** Migration 0154 (gap #88): sellable stock, or the warehouse's damaged location (expired goods back to the maker). */
  sourceLocation: PurchaseReturnSourceLocation;
  status: PurchaseReturnStatus;
  returnDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseReturnWithLines extends PurchaseReturn {
  lines: PurchaseReturnLine[];
}

/**
 * Returned by PurchaseReturnsService.confirm() only — carries the
 * originating goods receipt's warehouseId alongside the confirmed
 * return, purely so the controller can build the Event Bus payload
 * (PurchaseReturnStockListener needs to know which warehouse/location to
 * decrease) without a second round trip. Not a stored/domain field of
 * PurchaseReturn itself — see migration 0036 on why warehouse is never
 * duplicated onto this table.
 */
export interface PurchaseReturnConfirmation extends PurchaseReturnWithLines {
  warehouseId: string;
}

/**
 * A return as the user enters it (gap #72): items and quantities from one supplier, out of one warehouse. Each line
 * is spread over the receipts it can come from — see allocateReturnLines(). Exactly one of supplierId /
 * sourcePurchaseInvoiceId / goodsReceiptId says where the goods came from (the latter two narrow it to that invoice's
 * or that receipt's goods).
 */
export interface CreatePurchaseReturnInput {
  supplierId?: string;
  /** Required with supplierId; taken from the invoice / receipt otherwise (when it is a single warehouse). */
  warehouseId?: string;
  sourcePurchaseInvoiceId?: string;
  goodsReceiptId?: string;
  /** Gap #88: 'stock' (default) or 'damaged' — where in the warehouse the goods leave from. */
  sourceLocation?: PurchaseReturnSourceLocation;
  lines: CreatePurchaseReturnLineInput[];
  returnDate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

export interface CreatePurchaseReturnLineInput {
  productVariantId: string;
  /** The unit typed in (carton…); omitted / null = the item's base unit. */
  unitOfMeasureId?: string | null;
  quantity: number;
  reason?: string | null;
  notes?: string | null;
  /** Lots / serials to send back (line unit); required for serial-tracked items. */
  lots?: ReturnLot[];
}

/** Exactly the given receipt lines (the full return a purchase invoice cancel makes, #69). */
export interface CreatePurchaseReturnFromReceiptLinesInput {
  goodsReceiptId: string;
  lines: { goodsReceiptLineId: string; quantityReturned: number; reason?: string | null; notes?: string | null }[];
  returnDate?: string | null;
  notes?: string | null;
}

/** A receipt line goods can still be returned from, newest receipt first. */
export interface ReturnSourceLine {
  goodsReceiptLineId: string;
  goodsReceiptId: string;
  productVariantId: string;
  /** Received − already returned on confirmed returns, in base units. */
  returnableBase: number;
}

/** One requested line's share of one receipt line, in base units. */
export interface ReturnAllocation {
  requestIndex: number;
  goodsReceiptLineId: string;
  goodsReceiptId: string;
  baseQuantity: number;
}

export type AllocationResult =
  | { ok: true; allocations: ReturnAllocation[] }
  | { ok: false; productVariantId: string; requestedBase: number; availableBase: number };

const EPSILON = 1e-6;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Spreads each requested item over the receipt lines of that item, in the order given (newest receipt first), never
 * past what each can still return; two requests for the same item share what is left. Pure: the caller loads the
 * sources and turns the shares into return lines.
 */
export function allocateReturnLines(
  requests: readonly { productVariantId: string; baseQuantity: number }[],
  sources: readonly ReturnSourceLine[],
): AllocationResult {
  const left = new Map(sources.map((source) => [source.goodsReceiptLineId, source.returnableBase]));
  const allocations: ReturnAllocation[] = [];
  for (const [requestIndex, request] of requests.entries()) {
    let needed = request.baseQuantity;
    for (const source of sources) {
      if (needed <= EPSILON) break;
      if (source.productVariantId !== request.productVariantId) continue;
      const available = left.get(source.goodsReceiptLineId) ?? 0;
      if (available <= EPSILON) continue;
      const take = round4(Math.min(available, needed));
      left.set(source.goodsReceiptLineId, round4(available - take));
      needed = round4(needed - take);
      allocations.push({ requestIndex, goodsReceiptLineId: source.goodsReceiptLineId, goodsReceiptId: source.goodsReceiptId, baseQuantity: take });
    }
    if (needed > EPSILON) {
      const sameItem = requests.filter((other) => other.productVariantId === request.productVariantId);
      const availableBase = round4(
        sources.filter((source) => source.productVariantId === request.productVariantId).reduce((sum, source) => sum + source.returnableBase, 0),
      );
      return {
        ok: false,
        productVariantId: request.productVariantId,
        requestedBase: round4(sameItem.reduce((sum, other) => sum + other.baseQuantity, 0)),
        availableBase,
      };
    }
  }
  return { ok: true, allocations };
}

/**
 * Splits a line's picked lots over its allocated pieces, in order (all in the line's unit): each piece takes lots
 * until its quantity is covered. Lots must already add up to the line quantity.
 */
export function splitLotsOverPieces(lots: readonly ReturnLot[], pieceQuantities: readonly number[]): ReturnLot[][] {
  const queue = lots.map((lot) => ({ ...lot }));
  return pieceQuantities.map((quantity) => {
    const taken: ReturnLot[] = [];
    let needed = quantity;
    while (needed > EPSILON && queue.length > 0) {
      const head = queue[0]!;
      const take = round4(Math.min(head.quantity, needed));
      taken.push({ lotNumber: head.lotNumber, quantity: take });
      head.quantity = round4(head.quantity - take);
      needed = round4(needed - take);
      if (head.quantity <= EPSILON) queue.shift();
    }
    return taken;
  });
}
