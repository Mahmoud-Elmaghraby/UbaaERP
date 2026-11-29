/**
 * Sales Return (master doc §10, step 4 — Sales, Stage 7; the approved
 * research-pass addition — claude/sales-module-research.md). Records
 * goods physically sent back by a customer after a confirmed delivery —
 * see migration 0047's class comment for why this is deliberately
 * scoped to the physical/operational return, not a financial credit
 * note.
 */
export type SalesReturnStatus = 'draft' | 'confirmed' | 'cancelled';

/** Gap #88 (migration 0154): the returned goods' condition, and what happens to them. */
export type ReturnCondition = 'sellable' | 'damaged' | 'expired';
/** restock → sellable stock; quarantine → the warehouse's damaged location; write_off → straight to the loss account. */
export type ReturnDisposition = 'restock' | 'quarantine' | 'write_off';

export interface SalesReturnLine {
  condition: ReturnCondition;
  disposition: ReturnDisposition;
  id: string;
  salesReturnId: string;
  deliveryLineId: string;
  productVariantId: string;
  quantityReturned: number;
  reason: string | null;
  notes: string | null;
  createdAt: Date;
  /** Unit the line is in (null = product base unit) and base units per 1 of it — migration 0079. */
  unitOfMeasureId: string | null;
  unitFactor: number;
}

export interface SalesReturn {
  /** Migration 0130: the branch it belongs to. */
  branchId: string | null;
  id: string;
  returnNumber: string;
  deliveryId: string;
  status: SalesReturnStatus;
  returnDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface SalesReturnWithLines extends SalesReturn {
  lines: SalesReturnLine[];
}

/**
 * Returned by SalesReturnsService.confirm() only — carries the
 * originating delivery's warehouseId alongside the confirmed return,
 * purely so the controller can build the Event Bus payload
 * (SalesReturnStockListener needs to know which warehouse/location to
 * increase) without a second round trip. Not a stored/domain field of
 * SalesReturn itself — see migration 0047 on why warehouse is never
 * duplicated onto this table.
 */
export interface SalesReturnConfirmation extends SalesReturnWithLines {
  warehouseId: string;
  /** The sales credit note SalesReturnsService.confirm() auto-generates in the same transaction — see migration 0053. */
  creditNoteId: string;
}

/** productVariantId is always derived server-side from deliveryLineId, never taken from the caller. */
export interface CreateSalesReturnLineInput {
  /** Omitted = 'sellable' (back to stock). */
  condition?: ReturnCondition;
  /** Damaged / expired goods only: 'quarantine' (default) or 'write_off'. */
  disposition?: ReturnDisposition;
  deliveryLineId: string;
  quantityReturned: number;
  reason?: string | null;
  notes?: string | null;
}

export interface CreateSalesReturnInput {
  deliveryId: string;
  lines: CreateSalesReturnLineInput[];
  returnDate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

/** A line's condition and disposition, defaulted and checked (sellable goods are restocked; others never are). */
export function resolveReturnHandling(
  condition: ReturnCondition | undefined,
  disposition: ReturnDisposition | undefined,
): { condition: ReturnCondition; disposition: ReturnDisposition } | null {
  const c = condition ?? 'sellable';
  if (c === 'sellable') return disposition === undefined || disposition === 'restock' ? { condition: c, disposition: 'restock' } : null;
  const d = disposition ?? 'quarantine';
  return d === 'restock' ? null : { condition: c, disposition: d };
}
