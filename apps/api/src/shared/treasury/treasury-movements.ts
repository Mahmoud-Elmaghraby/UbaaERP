import { Global, Injectable, Module } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors/domain-errors';

/**
 * Every movement of money in or out of a treasury, from whichever module
 * owns the document — the same registry pattern as central printing: Sales
 * contributes customer receipts (and POS cash differences), Purchases
 * contributes supplier payments, Treasury its own vouchers. The Treasury
 * module turns them into balances and statements without importing Sales or
 * Purchases (CLAUDE.md §2.6), and a new money-moving document only needs a
 * source here to appear in every treasury report.
 */
export type TreasuryMovementKind =
  | 'payment_received'
  /** Migration 0141: a voided receipt / supplier payment — the money goes back on the void date. */
  | 'payment_received_void'
  | 'supplier_payment_void'
  | 'customer_refund'
  | 'supplier_payment'
  | 'pos_variance'
  | 'marketplace_fees'
  | 'expense'
  | 'income'
  | 'transfer_in'
  | 'transfer_out'
  | 'employee_loan'
  | 'employee_loan_repayment'
  | 'payroll'
  /** Migration 0145: a voided loan payout / cash repayment / salary payment, on its void date. */
  | 'employee_loan_void'
  | 'employee_loan_repayment_void'
  | 'payroll_void'
  /** Migration 0132: a manual journal line naming the treasury. */
  | 'journal_entry'
  /** Migration 0156 (gap #46): a cheque collection / clearing undone, on the undo date. */
  | 'cheque_collection_reversed'
  | 'cheque_clearing_reversed'
  /** Migration 0157: reps' commissions paid from a treasury, and a voided payment. */
  | 'commission_payment'
  | 'commission_payment_void'
  /** Migration 0159: a van settlement's hand-over / cash difference, and its void. */
  | 'van_settlement'
  | 'van_settlement_void'
  /** Migration 0161: fuel, maintenance or a renewal paid from a treasury, and its void. */
  | 'fleet_cost'
  | 'fleet_cost_void';

export interface TreasuryMovement {
  treasuryId: string;
  /** ISO date. */
  date: string;
  /** Signed minor units: + money in, − money out. */
  amountMinor: bigint;
  currency: string;
  kind: TreasuryMovementKind;
  documentId: string;
  number: string;
  /** Who paid / was paid, the other treasury of a transfer, the expense item… */
  counterparty: string | null;
  description: string | null;
  /** Tie-breaker within a date (creation time, ISO). */
  sequence: string;
}

export interface TreasuryMovementSource {
  /** Movements of one treasury, or of all treasuries when `treasuryId` is null. */
  listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]>;
  /**
   * The same movements' signed totals per treasury (simulation weak point W10): balances and the withdraw check read
   * these instead of loading every row. Computed in SQL with listMovements' own filters, so it must always equal the
   * sum of listMovements — test/integration/treasury-movement-totals.int-spec.ts compares both for every treasury.
   * A source whose amounts come from domain logic and that holds few rows may sum its own list (`totalsOf`).
   */
  sumMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryTotal[]>;
}

/** A source's signed total for one treasury (minor units). */
export interface TreasuryTotal {
  treasuryId: string | null;
  amountMinor: bigint;
}

/** SQL rows `{ treasury_id, total }` (the total as text, integral minor units) → totals. */
export function toTotals(rows: readonly { treasury_id: string | null; total: string | null }[]): TreasuryTotal[] {
  return rows.map((row) => ({ treasuryId: row.treasury_id, amountMinor: BigInt(row.total ?? '0') }));
}

/** Totals of an already-loaded movement list (for sources that sum their own list). */
export function totalsOf(movements: readonly TreasuryMovement[]): TreasuryTotal[] {
  return movements.map((m) => ({ treasuryId: m.treasuryId, amountMinor: m.amountMinor }));
}

@Injectable()
export class TreasuryMovementRegistry {
  private readonly sources: TreasuryMovementSource[] = [];

  register(...sources: TreasuryMovementSource[]): void {
    this.sources.push(...sources);
  }

  async list(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    const all = await Promise.all(this.sources.map((source) => source.listMovements(db, treasuryId)));
    return all.flat();
  }

  /** Every movement's signed total per treasury (without opening balances), summed in SQL by each source. */
  async sums(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<Map<string, bigint>> {
    const all = await Promise.all(this.sources.map((source) => source.sumMovements(db, treasuryId)));
    const totals = new Map<string, bigint>();
    for (const { treasuryId: id, amountMinor } of all.flat()) {
      if (!id || (treasuryId && id !== treasuryId)) continue;
      totals.set(id, (totals.get(id) ?? 0n) + amountMinor);
    }
    return totals;
  }

  /**
   * A cash box or e-wallet can't pay out more than it holds (opening balance
   * + every movement). Banks are exempt (an overdraft is a real thing there).
   * Locks the treasury row, so two payments from the same box in parallel
   * can't both pass — call it inside the transaction that records the
   * outflow, BEFORE writing it.
   */
  async assertCanWithdraw(trx: Kysely<TenantDatabase>, treasuryId: string | null, amountMinor: bigint): Promise<void> {
    if (!treasuryId || amountMinor <= 0n) return;
    const row = await trx
      .selectFrom('treasuries')
      .select(['name', 'kind', 'currency', 'opening_balance_amount'])
      .where('id', '=', treasuryId)
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.kind === 'bank') return;
    const balance = BigInt(row.opening_balance_amount) + ((await this.sums(trx, treasuryId)).get(treasuryId) ?? 0n);
    if (balance >= amountMinor) return;
    throw new BusinessRuleError(`Treasury "${row.name}" holds ${balance} and can't pay out ${amountMinor}.`, {
      code: 'TREASURY.INSUFFICIENT_BALANCE',
      params: { name: row.name, balance: formatMinor(balance), amount: formatMinor(amountMinor), currency: row.currency },
    });
  }
}

function formatMinor(value: bigint): string {
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

@Global()
@Module({ providers: [TreasuryMovementRegistry], exports: [TreasuryMovementRegistry] })
export class TreasuryMovementsModule {}
