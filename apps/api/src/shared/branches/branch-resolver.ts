import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';

/**
 * Where a document belongs (migration 0130: a branch is a dimension, one company). Read-only
 * lookups any module may use — configuration-style data, not another module's behaviour
 * (CLAUDE.md §2.6). The first hint that resolves wins; nothing resolves → the main branch.
 */
export interface BranchHints {
  branchId?: string | null;
  warehouseId?: string | null;
  treasuryId?: string | null;
  posSessionId?: string | null;
  salesOrderId?: string | null;
  deliveryId?: string | null;
  salesReturnId?: string | null;
  purchaseOrderId?: string | null;
  goodsReceiptId?: string | null;
  purchaseReturnId?: string | null;
}

export async function mainBranchId(db: Kysely<TenantDatabase>): Promise<string> {
  const row = await db.selectFrom('branches').select('id').where('is_main', '=', true).executeTakeFirst();
  if (row) return row.id;
  // A tenant provisioned before 0130 always has one; this only guards a hand-edited database.
  const any = await db.selectFrom('branches').select('id').orderBy('created_at').executeTakeFirstOrThrow();
  return any.id;
}

export async function resolveBranchId(db: Kysely<TenantDatabase>, hints: BranchHints = {}): Promise<string> {
  if (hints.branchId) return hints.branchId;
  const viaTable = async (
    table: 'warehouses' | 'treasuries' | 'pos_sessions' | 'sales_orders' | 'purchase_orders' | 'sales_returns' | 'purchase_returns',
    id: string | null | undefined,
  ): Promise<string | null> => {
    if (!id) return null;
    const row = await db.selectFrom(table).select('branch_id').where('id', '=', id).executeTakeFirst();
    return (row?.branch_id as string | null | undefined) ?? null;
  };
  const viaDelivery = async (id: string | null | undefined) => {
    if (!id) return null;
    const row = await db
      .selectFrom('deliveries as d')
      .innerJoin('warehouses as w', 'w.id', 'd.warehouse_id')
      .select('w.branch_id')
      .where('d.id', '=', id)
      .executeTakeFirst();
    return row?.branch_id ?? null;
  };
  const viaGoodsReceipt = async (id: string | null | undefined) => {
    if (!id) return null;
    const row = await db
      .selectFrom('goods_receipts as g')
      .innerJoin('warehouses as w', 'w.id', 'g.warehouse_id')
      .select('w.branch_id')
      .where('g.id', '=', id)
      .executeTakeFirst();
    return row?.branch_id ?? null;
  };
  return (
    (await viaTable('pos_sessions', hints.posSessionId)) ??
    (await viaTable('warehouses', hints.warehouseId)) ??
    (await viaTable('treasuries', hints.treasuryId)) ??
    (await viaDelivery(hints.deliveryId)) ??
    (await viaGoodsReceipt(hints.goodsReceiptId)) ??
    (await viaTable('sales_returns', hints.salesReturnId)) ??
    (await viaTable('purchase_returns', hints.purchaseReturnId)) ??
    (await viaTable('sales_orders', hints.salesOrderId)) ??
    (await viaTable('purchase_orders', hints.purchaseOrderId)) ??
    (await mainBranchId(db))
  );
}

/** Source documents whose own branch_id a journal entry takes (same mapping as migration 0130). */
type SourceTable =
  | 'sales_invoices'
  | 'sales_credit_notes'
  | 'payments_received'
  | 'customer_refunds'
  | 'financial_credit_notes'
  | 'financial_debit_notes'
  | 'pos_sessions'
  | 'channel_settlements'
  | 'purchase_invoices'
  | 'purchase_debit_notes'
  | 'supplier_payments'
  | 'treasury_vouchers'
  | 'treasuries'
  | 'hr_payroll_runs';

const SOURCE_TABLES: Record<string, SourceTable> = {
  sales_invoice: 'sales_invoices',
  sales_credit_note: 'sales_credit_notes',
  payment_received: 'payments_received',
  customer_refund: 'customer_refunds',
  financial_credit_note: 'financial_credit_notes',
  financial_debit_note: 'financial_debit_notes',
  pos_session: 'pos_sessions',
  channel_settlement: 'channel_settlements',
  purchase_invoice: 'purchase_invoices',
  purchase_debit_note: 'purchase_debit_notes',
  supplier_payment: 'supplier_payments',
  treasury_voucher: 'treasury_vouchers',
  treasury_opening_balance: 'treasuries',
  hr_payroll: 'hr_payroll_runs',
  // A cheque's status entries (Accounting listeners) point at the payment the cheque came with.
  cheque_collected: 'payments_received',
  cheque_bounced: 'payments_received',
  cheque_cleared: 'supplier_payments',
  // Gap #46 (migration 0156): our issued cheque bounced.
  cheque_issued_bounced: 'supplier_payments',
};

/**
 * HR money documents carry no branch of their own: they take the branch of the treasury the money
 * moved through (disbursed loan, repayment, salary payment).
 */
const TREASURY_SOURCES: Record<string, TreasurySourceTable> = {
  hr_loan: 'hr_loans',
  hr_loan_repayment: 'hr_loan_repayments',
  hr_payroll_payment: 'hr_payroll_payments',
  // Migration 0157: reps' commissions paid from a treasury.
  commission_payment: 'commission_payments',
};
type TreasurySourceTable = 'hr_loans' | 'hr_loan_repayments' | 'hr_payroll_payments' | 'commission_payments';

/**
 * Suffixes of the entries that undo a document (a cancelled voucher, a cancelled refund…). They
 * are booked under their own source type so they do not collide with the original entry, but they
 * belong to the original document's branch — before 2026-11-20 they fell through to the main
 * branch and a branch's P&L kept the cancelled expense while the main branch showed its reversal.
 */
const REVERSAL_SUFFIXES = ['_cancellation', '_cancel', '_reversal'] as const;

/**
 * The source type whose document an automatic entry belongs to, for branch purposes: reversal
 * suffixes stripped, and the per-allocation exchange-difference entries (`payment_fx:<id>`) mapped
 * to the payment they were booked for. Exported for its unit test.
 */
export function branchSourceType(sourceType: string): string {
  if (sourceType.startsWith('payment_fx:')) return 'payment_fx';
  // A cheque step keyed by its event (migration 0156): 'cheque_bounced:<eventId>', 'cheque_collected_reversal:<eventId>'…
  if (sourceType.startsWith('cheque_') && sourceType.includes(':')) return branchSourceType(sourceType.slice(0, sourceType.indexOf(':')));
  // The mirror of a voided document (migration 0141): '<type>:void' belongs to that document.
  if (sourceType.endsWith(':void')) return branchSourceType(sourceType.slice(0, -':void'.length));
  for (const suffix of REVERSAL_SUFFIXES) {
    if (sourceType.endsWith(suffix)) {
      const base = sourceType.slice(0, -suffix.length);
      if (SOURCE_TABLES[base] || TREASURY_SOURCES[base]) return base;
    }
  }
  return sourceType;
}

/** How branchOfSource() finds the branch of a source type — exported for its unit test. */
export type BranchSourceLookup =
  | { kind: 'table'; table: SourceTable }
  | { kind: 'treasury'; table: TreasurySourceTable }
  | { kind: 'payment' }
  | { kind: 'goods_receipt' }
  | { kind: 'stock' };

export function branchSourceLookup(sourceType: string): BranchSourceLookup {
  const type = branchSourceType(sourceType);
  if (SOURCE_TABLES[type]) return { kind: 'table', table: SOURCE_TABLES[type]! };
  if (TREASURY_SOURCES[type]) return { kind: 'treasury', table: TREASURY_SOURCES[type]! };
  // A realized exchange difference is booked against the customer receipt or supplier payment.
  if (type === 'payment_fx') return { kind: 'payment' };
  if (type === 'goods_receipt_exchange_difference') return { kind: 'goods_receipt' };
  // COGS, stock restorations, inventory valuation entries: the warehouse their movements touched.
  return { kind: 'stock' };
}

/**
 * The branch of the document an automatic journal entry was made from: its own branch_id, or —
 * for stock-driven entries (COGS, receipts, adjustments, counts) — the warehouse its movements
 * touched. A cancellation / reversal entry takes the branch of the document it undoes. Null when
 * the source has none (the caller falls back to the main branch).
 */
export async function branchOfSource(
  db: Kysely<TenantDatabase>,
  sourceType: string | null | undefined,
  sourceId: string | null | undefined,
): Promise<string | null> {
  if (!sourceType || !sourceId) return null;
  const lookup = branchSourceLookup(sourceType);
  const ownBranch = async (table: SourceTable): Promise<string | null> => {
    const row = await db.selectFrom(table).select('branch_id').where('id', '=', sourceId).executeTakeFirst();
    return (row?.branch_id as string | null | undefined) ?? null;
  };
  if (lookup.kind === 'table') {
    const branch = await ownBranch(lookup.table);
    if (branch) return branch;
  } else if (lookup.kind === 'payment') {
    const branch = (await ownBranch('payments_received')) ?? (await ownBranch('supplier_payments'));
    if (branch) return branch;
  } else if (lookup.kind === 'treasury') {
    const branch = await treasuryBranchOf(db, lookup.table, sourceId);
    if (branch) return branch;
  } else if (lookup.kind === 'goods_receipt') {
    const row = await db
      .selectFrom('goods_receipts as g')
      .innerJoin('warehouses as w', 'w.id', 'g.warehouse_id')
      .select('w.branch_id')
      .where('g.id', '=', sourceId)
      .executeTakeFirst();
    if (row?.branch_id) return row.branch_id;
  }
  const moved = await db
    .selectFrom('stock_movements as m')
    .innerJoin('warehouses as w', 'w.id', 'm.warehouse_id')
    .select('w.branch_id')
    .where('m.reference_id', '=', sourceId)
    .orderBy('m.created_at')
    .executeTakeFirst();
  return moved?.branch_id ?? null;
}

/** The branch of the treasury an HR money document moved its cash through. */
async function treasuryBranchOf(
  db: Kysely<TenantDatabase>,
  table: TreasurySourceTable,
  id: string,
): Promise<string | null> {
  let treasuryId: string | null | undefined;
  if (table === 'hr_loans') {
    treasuryId = (await db.selectFrom('hr_loans').select('treasury_id').where('id', '=', id).executeTakeFirst())?.treasury_id;
  } else if (table === 'hr_loan_repayments') {
    treasuryId = (await db.selectFrom('hr_loan_repayments').select('treasury_id').where('id', '=', id).executeTakeFirst())?.treasury_id;
  } else if (table === 'commission_payments') {
    treasuryId = (await db.selectFrom('commission_payments').select('treasury_id').where('id', '=', id).executeTakeFirst())?.treasury_id;
  } else {
    treasuryId = (await db.selectFrom('hr_payroll_payments').select('treasury_id').where('id', '=', id).executeTakeFirst())?.treasury_id;
  }
  if (!treasuryId) return null;
  const treasury = await db.selectFrom('treasuries').select('branch_id').where('id', '=', treasuryId).executeTakeFirst();
  return treasury?.branch_id ?? null;
}
