import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { TreasuryMovementRegistry, type TreasuryMovement, type TreasuryMovementSource } from '../../../shared/treasury/treasury-movements';

/**
 * Reps' commissions paid out of a treasury (migration 0157), for treasury balances and statements.
 * A voided payment keeps its row and adds the money coming back on the void date.
 */
@Injectable()
export class CommissionMovements implements TreasuryMovementSource, OnModuleInit {
  constructor(private readonly registry: TreasuryMovementRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    let q = db
      .selectFrom('commission_payments as p')
      .innerJoin('commission_sheets as s', 's.id', 'p.sheet_id')
      .select(['p.id', 'p.number', 'p.treasury_id', 'p.paid_on', 'p.amount_minor', 'p.currency', 'p.created_at', 'p.line_ids', 'p.status', 'p.void_date', 'p.voided_at', 's.number as sheet_number', 's.month']);
    if (treasuryId) q = q.where('p.treasury_id', '=', treasuryId);
    const out: TreasuryMovement[] = [];
    for (const p of await q.execute()) {
      const base = {
        treasuryId: p.treasury_id,
        currency: p.currency,
        documentId: p.id,
        number: p.number,
        counterparty: `${p.sheet_number} — ${p.month.slice(0, 7)}`,
        description: `${p.line_ids.length}`,
      };
      out.push({ ...base, date: p.paid_on, amountMinor: -BigInt(p.amount_minor), kind: 'commission_payment', sequence: new Date(p.created_at).toISOString() });
      if (p.status === 'voided' && p.void_date) {
        out.push({
          ...base,
          date: p.void_date,
          amountMinor: BigInt(p.amount_minor),
          kind: 'commission_payment_void',
          sequence: new Date(p.voided_at ?? p.created_at).toISOString(),
        });
      }
    }
    return out;
  }
}
