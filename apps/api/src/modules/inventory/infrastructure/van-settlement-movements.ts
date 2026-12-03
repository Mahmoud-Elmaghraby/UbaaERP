import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { TreasuryMovementRegistry, type TreasuryMovement, type TreasuryMovementSource, type TreasuryTotal, totalsOf } from '../../../shared/treasury/treasury-movements';
import { planCash, type VanShortageTreatment } from '../domain/van-settlement';

/**
 * The cash a van settlement (migration 0159) moves, for treasury balances and statements: the hand-over out of
 * the rep's box into the hand-over box, the cash difference written on the rep's box (a shortage leaves it —
 * as a loan, an expense or cash paid into the hand-over box; a surplus comes in), and the stock shortage the
 * rep paid in cash. A voided settlement keeps its rows and adds the opposite movements on the void date.
 */
@Injectable()
export class VanSettlementMovements implements TreasuryMovementSource, OnModuleInit {
  constructor(private readonly registry: TreasuryMovementRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    let q = db
      .selectFrom('van_settlements as s')
      .innerJoin('sales_reps as r', 'r.id', 's.sales_rep_id')
      .leftJoin('treasuries as ct', 'ct.id', 's.cash_treasury_id')
      .leftJoin('treasuries as ht', 'ht.id', 's.hand_over_treasury_id')
      .select([
        's.id',
        's.number',
        's.status',
        's.settlement_date',
        's.currency',
        's.cash_treasury_id',
        's.hand_over_treasury_id',
        's.cash_expected_minor',
        's.cash_counted_minor',
        's.hand_over_minor',
        's.cash_treatment',
        's.stock_treatment',
        's.stock_shortage_charge_minor',
        's.approved_at',
        's.void_date',
        's.voided_at',
        'r.name as rep_name',
        'ct.name as cash_name',
        'ht.name as hand_over_name',
      ])
      .where('s.status', 'in', ['approved', 'voided']);
    if (treasuryId) q = q.where((eb) => eb.or([eb('s.cash_treasury_id', '=', treasuryId), eb('s.hand_over_treasury_id', '=', treasuryId)]));

    const out: TreasuryMovement[] = [];
    for (const s of await q.execute()) {
      const sequence = new Date(s.approved_at ?? s.settlement_date).toISOString();
      const voidSequence = new Date(s.voided_at ?? s.approved_at ?? s.settlement_date).toISOString();
      const cash = planCash({
        expected: BigInt(s.cash_expected_minor),
        counted: s.cash_treasury_id ? BigInt(s.cash_counted_minor ?? '0') : 0n,
        handOver: BigInt(s.hand_over_minor),
        treatment: s.cash_treatment as VanShortageTreatment | null,
      });
      const stockPaidIn = s.stock_treatment === 'paid' ? BigInt(s.stock_shortage_charge_minor) : 0n;
      const parts: { treasuryId: string | null; amount: bigint; counterparty: string | null; description: string }[] = [
        { treasuryId: s.cash_treasury_id, amount: -cash.outOfRepBox, counterparty: s.hand_over_name ?? s.rep_name, description: 'تسوية المندوب' },
        {
          treasuryId: s.hand_over_treasury_id,
          amount: BigInt(s.hand_over_minor) + cash.paidIn + stockPaidIn,
          counterparty: s.cash_name ?? s.rep_name,
          description: 'استلام من المندوب',
        },
      ];
      for (const part of parts) {
        if (!part.treasuryId || part.amount === 0n) continue;
        if (treasuryId && part.treasuryId !== treasuryId) continue;
        const base = { treasuryId: part.treasuryId, currency: s.currency, documentId: s.id, number: s.number, counterparty: part.counterparty, description: part.description };
        out.push({ ...base, date: s.settlement_date, amountMinor: part.amount, kind: 'van_settlement', sequence });
        if (s.status === 'voided' && s.void_date) {
          out.push({ ...base, date: s.void_date, amountMinor: -part.amount, kind: 'van_settlement_void', sequence: voidSequence });
        }
      }
    }
    return out;
  }

  /**
   * Totals (W10): a settlement's cash split comes from the domain (planCash) and settlements are few (one per rep and
   * day), so this source sums its own list rather than repeating the rule in SQL.
   */
  async sumMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryTotal[]> {
    return totalsOf(await this.listMovements(db, treasuryId));
  }
}
