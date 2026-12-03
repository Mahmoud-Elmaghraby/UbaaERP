import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { TreasuryMovementRegistry, type TreasuryMovement, type TreasuryMovementSource, type TreasuryTotal, toTotals } from '../../../shared/treasury/treasury-movements';

/**
 * Loans paid out of a treasury (out) and cash paid back into one (in), for treasury balances and
 * statements. A voided payout or repayment (migration 0145) keeps its row and adds the opposite
 * movement on the void date.
 */
@Injectable()
export class HrLoanMovements implements TreasuryMovementSource, OnModuleInit {
  constructor(private readonly registry: TreasuryMovementRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    let loans = db
      .selectFrom('hr_loans as l')
      .innerJoin('employees as e', 'e.id', 'l.employee_id')
      .select(['l.id', 'l.number', 'l.treasury_id', 'l.disbursed_on', 'l.amount_minor', 'l.currency', 'l.created_at', 'l.status', 'l.void_date', 'l.voided_at', 'e.full_name'])
      .where('l.status', 'in', ['active', 'closed', 'voided'])
      // Migration 0159: a van settlement's loan moved no cash (the settlement lists its own).
      .where('l.treasury_id', 'is not', null);
    if (treasuryId) loans = loans.where('l.treasury_id', '=', treasuryId);
    let repayments = db
      .selectFrom('hr_loan_repayments as r')
      .innerJoin('hr_loans as l', 'l.id', 'r.loan_id')
      .innerJoin('employees as e', 'e.id', 'l.employee_id')
      .select(['r.id', 'r.number', 'r.treasury_id', 'r.repaid_on', 'r.amount_minor', 'r.currency', 'r.created_at', 'r.status', 'r.void_date', 'r.voided_at', 'e.full_name', 'l.number as loan_number']);
    if (treasuryId) repayments = repayments.where('r.treasury_id', '=', treasuryId);

    const out: TreasuryMovement[] = [];
    for (const l of await loans.execute()) {
      const base = { treasuryId: l.treasury_id!, currency: l.currency, documentId: l.id, number: l.number, counterparty: l.full_name, description: null };
      out.push({ ...base, date: l.disbursed_on!, amountMinor: -BigInt(l.amount_minor), kind: 'employee_loan', sequence: new Date(l.created_at).toISOString() });
      if (l.status === 'voided' && l.void_date) {
        out.push({ ...base, date: l.void_date, amountMinor: BigInt(l.amount_minor), kind: 'employee_loan_void', sequence: new Date(l.voided_at ?? l.created_at).toISOString() });
      }
    }
    for (const r of await repayments.execute()) {
      const base = { treasuryId: r.treasury_id, currency: r.currency, documentId: r.id, number: r.number, counterparty: r.full_name, description: r.loan_number };
      out.push({ ...base, date: r.repaid_on, amountMinor: BigInt(r.amount_minor), kind: 'employee_loan_repayment', sequence: new Date(r.created_at).toISOString() });
      if (r.status === 'voided' && r.void_date) {
        out.push({
          ...base,
          date: r.void_date,
          amountMinor: -BigInt(r.amount_minor),
          kind: 'employee_loan_repayment_void',
          sequence: new Date(r.voided_at ?? r.created_at).toISOString(),
        });
      }
    }
    return out;
  }

  /**
   * Totals in SQL (W10), with listMovements' filters: a payout leaves the treasury and comes back if voided (with a void
   * date); a repayment enters it and leaves again if voided.
   */
  async sumMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryTotal[]> {
    let loans = db
      .selectFrom('hr_loans as l')
      .select(['l.treasury_id', sql<string>`SUM(-l.amount_minor + CASE WHEN l.status = 'voided' AND l.void_date IS NOT NULL THEN l.amount_minor ELSE 0 END)::text`.as('total')])
      .where('l.status', 'in', ['active', 'closed', 'voided'])
      .where('l.treasury_id', 'is not', null)
      .groupBy('l.treasury_id');
    if (treasuryId) loans = loans.where('l.treasury_id', '=', treasuryId);
    let repayments = db
      .selectFrom('hr_loan_repayments as r')
      .innerJoin('hr_loans as l', 'l.id', 'r.loan_id')
      .select(['r.treasury_id', sql<string>`SUM(r.amount_minor - CASE WHEN r.status = 'voided' AND r.void_date IS NOT NULL THEN r.amount_minor ELSE 0 END)::text`.as('total')])
      .groupBy('r.treasury_id');
    if (treasuryId) repayments = repayments.where('r.treasury_id', '=', treasuryId);
    const [a, b] = await Promise.all([loans.execute(), repayments.execute()]);
    return [...toTotals(a), ...toTotals(b)];
  }
}
