import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { TreasuryMovementRegistry, type TreasuryMovement, type TreasuryMovementSource, type TreasuryTotal, toTotals } from '../../../shared/treasury/treasury-movements';

/**
 * Salaries paid out of a treasury, for treasury balances and statements. A voided payment
 * (migration 0145) keeps its row and adds the money coming back on the void date.
 */
@Injectable()
export class HrPayrollMovements implements TreasuryMovementSource, OnModuleInit {
  constructor(private readonly registry: TreasuryMovementRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    let q = db
      .selectFrom('hr_payroll_payments as p')
      .innerJoin('hr_payroll_runs as r', 'r.id', 'p.run_id')
      .select([
        'p.id',
        'p.number',
        'p.treasury_id',
        'p.paid_on',
        'p.amount_minor',
        'p.currency',
        'p.created_at',
        'p.line_count',
        'p.status',
        'p.void_date',
        'p.voided_at',
        'r.number as run_number',
        'r.pay_month',
      ])
      .where('p.amount_minor', '>', '0');
    if (treasuryId) q = q.where('p.treasury_id', '=', treasuryId);
    const out: TreasuryMovement[] = [];
    for (const p of await q.execute()) {
      const base = {
        treasuryId: p.treasury_id,
        currency: p.currency,
        documentId: p.id,
        number: p.number,
        counterparty: `${p.run_number} — ${p.pay_month.slice(0, 7)}`,
        description: `${p.line_count}`,
      };
      out.push({ ...base, date: p.paid_on, amountMinor: -BigInt(p.amount_minor), kind: 'payroll', sequence: new Date(p.created_at).toISOString() });
      if (p.status === 'voided' && p.void_date) {
        out.push({
          ...base,
          date: p.void_date,
          amountMinor: BigInt(p.amount_minor),
          kind: 'payroll_void',
          sequence: new Date(p.voided_at ?? p.created_at).toISOString(),
        });
      }
    }
    return out;
  }

  /** Totals in SQL (W10), as listMovements: a salary payment leaves the treasury and comes back if voided. */
  async sumMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryTotal[]> {
    let q = db
      .selectFrom('hr_payroll_payments as p')
      .innerJoin('hr_payroll_runs as r', 'r.id', 'p.run_id')
      .select(['p.treasury_id', sql<string>`SUM(-p.amount_minor + CASE WHEN p.status = 'voided' AND p.void_date IS NOT NULL THEN p.amount_minor ELSE 0 END)::text`.as('total')])
      .where('p.amount_minor', '>', '0')
      .groupBy('p.treasury_id');
    if (treasuryId) q = q.where('p.treasury_id', '=', treasuryId);
    return toTotals(await q.execute());
  }
}
