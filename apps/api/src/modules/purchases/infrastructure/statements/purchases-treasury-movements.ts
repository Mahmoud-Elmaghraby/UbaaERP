import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { toIsoDay } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import {
  TreasuryMovementRegistry,
  type TreasuryMovement,
  type TreasuryMovementSource,
  type TreasuryTotal,
  toTotals,
} from '../../../../shared/treasury/treasury-movements';

/** Purchases' money movements for the Treasury module: posted supplier payments (money out); our cheques when they clear. */
@Injectable()
export class PurchasesTreasuryMovements implements TreasuryMovementSource, OnModuleInit {
  constructor(private readonly registry: TreasuryMovementRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    let payments = db
      .selectFrom('supplier_payments as p')
      .innerJoin('suppliers as s', 's.id', 'p.supplier_id')
      .select(['p.id', 'p.payment_number', 'p.payment_date', 'p.created_at', 'p.amount_amount', 'p.amount_currency', 'p.treasury_id', 'p.reference_number', 's.name', 'p.payment_method', 'p.cheque_status_date', 'p.status', 'p.void_date', 'p.void_reason'])
      // A voided payment (migration 0141) keeps its movement; the money comes back on the void date.
      .where('p.status', 'in', ['posted', 'voided'])
      .where('p.treasury_id', 'is not', null)
      // Our cheque leaves the bank through its clearing events (below).
      .where('p.payment_method', '!=', 'check');
    if (treasuryId) payments = payments.where('p.treasury_id', '=', treasuryId);

    // Migration 0156 (gap #46): each clearing takes the cheque's money out of the bank, each undo puts it back.
    let cheques = db
      .selectFrom('cheque_events as e')
      .innerJoin('supplier_payments as p', 'p.id', 'e.supplier_payment_id')
      .innerJoin('suppliers as s', 's.id', 'p.supplier_id')
      .select(['e.action', 'e.event_date', 'e.treasury_id', 'e.reason', 'e.created_at', 'p.id', 'p.payment_number', 'p.amount_amount', 'p.amount_currency', 'p.cheque_number', 's.name'])
      .where('e.action', 'in', ['cleared', 'clearing_reversed'])
      .where('e.treasury_id', 'is not', null);
    if (treasuryId) cheques = cheques.where('e.treasury_id', '=', treasuryId);
    const [rows, chequeRows] = await Promise.all([payments.execute(), cheques.execute()]);
    const chequeMovements: TreasuryMovement[] = chequeRows.map((e) => ({
      treasuryId: e.treasury_id!,
      date: toIsoDay(e.event_date),
      amountMinor: e.action === 'cleared' ? -BigInt(e.amount_amount) : BigInt(e.amount_amount),
      currency: e.amount_currency,
      kind: e.action === 'cleared' ? 'supplier_payment' : 'cheque_clearing_reversed',
      documentId: e.id,
      number: e.payment_number,
      counterparty: e.name,
      description: e.action === 'cleared' ? e.cheque_number : e.reason,
      sequence: e.created_at.toISOString(),
    }));
    return [...chequeMovements, ...rows.flatMap((r) => [{
      treasuryId: r.treasury_id!,
      date: r.payment_date ?? localIsoDate(r.created_at),
      amountMinor: -BigInt(r.amount_amount),
      currency: r.amount_currency,
      kind: 'supplier_payment' as const,
      documentId: r.id,
      number: r.payment_number,
      counterparty: r.name,
      description: r.reference_number,
      sequence: r.created_at.toISOString(),
    }, ...(r.status === 'voided'
      ? [{
          treasuryId: r.treasury_id!,
          date: toIsoDay(r.void_date ?? r.created_at),
          amountMinor: BigInt(r.amount_amount),
          currency: r.amount_currency,
          kind: 'supplier_payment_void' as const,
          documentId: r.id,
          number: r.payment_number,
          counterparty: r.name,
          description: r.void_reason,
          sequence: `${toIsoDay(r.void_date ?? r.created_at)}T23:59:59`,
        }]
      : [])])];
  }

  /**
   * Totals in SQL (W10), with listMovements' filters: posted payments out (a voided one is listed out and in again, so
   * it nets to 0), cheque clearings out / their undos in.
   */
  async sumMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryTotal[]> {
    let payments = db
      .selectFrom('supplier_payments as p')
      .select(['p.treasury_id', sql<string>`(-SUM(p.amount_amount))::text`.as('total')])
      .where('p.status', '=', 'posted')
      .where('p.treasury_id', 'is not', null)
      .where('p.payment_method', '!=', 'check')
      .groupBy('p.treasury_id');
    if (treasuryId) payments = payments.where('p.treasury_id', '=', treasuryId);
    let cheques = db
      .selectFrom('cheque_events as e')
      .innerJoin('supplier_payments as p', 'p.id', 'e.supplier_payment_id')
      .select(['e.treasury_id', sql<string>`SUM(CASE WHEN e.action = 'cleared' THEN -p.amount_amount ELSE p.amount_amount END)::text`.as('total')])
      .where('e.action', 'in', ['cleared', 'clearing_reversed'])
      .where('e.treasury_id', 'is not', null)
      .groupBy('e.treasury_id');
    if (treasuryId) cheques = cheques.where('e.treasury_id', '=', treasuryId);
    const [a, b] = await Promise.all([payments.execute(), cheques.execute()]);
    return [...toTotals(a), ...toTotals(b)];
  }
}
