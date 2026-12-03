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

/**
 * Sales' money movements for the Treasury module: posted customer receipts
 * (money in), refunds paid back to customers (money out) and POS cash-count differences (over = in, short = out) of the
 * session's cash box.
 */
@Injectable()
export class SalesTreasuryMovements implements TreasuryMovementSource, OnModuleInit {
  constructor(private readonly registry: TreasuryMovementRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    let receipts = db
      .selectFrom('payments_received as p')
      .innerJoin('customers as c', 'c.id', 'p.customer_id')
      .select(['p.id', 'p.payment_number', 'p.payment_date', 'p.created_at', 'p.amount_amount', 'p.amount_currency', 'p.treasury_id', 'p.reference_number', 'c.name', 'p.payment_method', 'p.cheque_status_date', 'p.cheque_number', 'p.status', 'p.void_date', 'p.void_reason'])
      // A voided receipt (migration 0141) keeps its movement; the money leaves again on the void date.
      .where('p.status', 'in', ['posted', 'voided'])
      .where('p.treasury_id', 'is not', null)
      // A cheque reaches a bank through its collection events (below).
      .where('p.payment_method', '!=', 'check');
    if (treasuryId) receipts = receipts.where('p.treasury_id', '=', treasuryId);

    // Migration 0156 (gap #46): each collection puts the cheque's money in the bank, each undo takes it out again.
    let cheques = db
      .selectFrom('cheque_events as e')
      .innerJoin('payments_received as p', 'p.id', 'e.payment_received_id')
      .innerJoin('customers as c', 'c.id', 'p.customer_id')
      .select(['e.action', 'e.event_date', 'e.treasury_id', 'e.reason', 'e.created_at', 'p.id', 'p.payment_number', 'p.amount_amount', 'p.amount_currency', 'p.cheque_number', 'c.name'])
      .where('e.action', 'in', ['collected', 'collection_reversed'])
      .where('e.treasury_id', 'is not', null);
    if (treasuryId) cheques = cheques.where('e.treasury_id', '=', treasuryId);

    let sessions = db
      .selectFrom('pos_sessions')
      .select(['id', 'variance_amount', 'currency', 'treasury_id', 'closed_at'])
      .where('status', '=', 'closed')
      .where('treasury_id', 'is not', null)
      .where('variance_amount', 'is not', null)
      .where('variance_amount', '<>', '0');
    if (treasuryId) sessions = sessions.where('treasury_id', '=', treasuryId);

    // Fees a marketplace kept on a posted settlement leave the channel's treasury.
    let fees = db
      .selectFrom('channel_settlement_lines as l')
      .innerJoin('channel_settlements as s', 's.id', 'l.channel_settlement_id')
      .innerJoin('sales_channels as ch', 'ch.id', 's.sales_channel_id')
      .select(['s.id', 's.settlement_number', 's.statement_date', 's.currency', 's.created_at', 'ch.treasury_id', 'ch.name'])
      .select((eb) => eb.fn.sum<string>('l.amount').as('total'))
      .where('s.status', '=', 'posted')
      .where('l.kind', '=', 'fee')
      .where('ch.treasury_id', 'is not', null)
      .groupBy(['s.id', 'ch.treasury_id', 'ch.name']);
    if (treasuryId) fees = fees.where('ch.treasury_id', '=', treasuryId);

    let refunds = db
      .selectFrom('customer_refunds as r')
      .innerJoin('customers as c', 'c.id', 'r.customer_id')
      .select(['r.id', 'r.refund_number', 'r.refund_date', 'r.amount', 'r.currency', 'r.treasury_id', 'r.reference', 'r.created_at', 'c.name'])
      .where('r.status', '=', 'posted')
      .where('r.treasury_id', 'is not', null);
    if (treasuryId) refunds = refunds.where('r.treasury_id', '=', treasuryId);

    const [receiptRows, chequeRows, sessionRows, feeRows, refundRows] = await Promise.all([
      receipts.execute(),
      cheques.execute(),
      sessions.execute(),
      fees.execute(),
      refunds.execute(),
    ]);
    return [
      ...receiptRows.map((r) => ({
        treasuryId: r.treasury_id!,
        date: r.payment_date ?? localIsoDate(r.created_at),
        amountMinor: BigInt(r.amount_amount),
        currency: r.amount_currency,
        kind: 'payment_received' as const,
        documentId: r.id,
        number: r.payment_number,
        counterparty: r.name,
        description: r.reference_number,
        sequence: r.created_at.toISOString(),
      })),
      ...receiptRows
        .filter((r) => r.status === 'voided')
        .map((r) => ({
          treasuryId: r.treasury_id!,
          date: toIsoDay(r.void_date ?? r.created_at),
          amountMinor: -BigInt(r.amount_amount),
          currency: r.amount_currency,
          kind: 'payment_received_void' as const,
          documentId: r.id,
          number: r.payment_number,
          counterparty: r.name,
          description: r.void_reason,
          sequence: `${toIsoDay(r.void_date ?? r.created_at)}T23:59:59`,
        })),
      ...chequeRows.map((e) => ({
        treasuryId: e.treasury_id!,
        date: toIsoDay(e.event_date),
        amountMinor: e.action === 'collected' ? BigInt(e.amount_amount) : -BigInt(e.amount_amount),
        currency: e.amount_currency,
        kind: e.action === 'collected' ? ('payment_received' as const) : ('cheque_collection_reversed' as const),
        documentId: e.id,
        number: e.payment_number,
        counterparty: e.name,
        description: e.action === 'collected' ? e.cheque_number : e.reason,
        sequence: e.created_at.toISOString(),
      })),
      ...sessionRows.map((s) => ({
        treasuryId: s.treasury_id!,
        date: localIsoDate(s.closed_at ?? new Date()),
        amountMinor: BigInt(s.variance_amount!),
        currency: s.currency,
        kind: 'pos_variance' as const,
        documentId: s.id,
        number: s.id.slice(0, 8),
        counterparty: null,
        description: null,
        sequence: (s.closed_at ?? new Date()).toISOString(),
      })),
      ...feeRows.map((f) => ({
        treasuryId: f.treasury_id!,
        date: f.statement_date,
        amountMinor: -BigInt(f.total),
        currency: f.currency,
        kind: 'marketplace_fees' as const,
        documentId: f.id,
        number: f.settlement_number,
        counterparty: f.name,
        description: null,
        sequence: f.created_at.toISOString(),
      })),
      ...refundRows.map((r) => ({
        treasuryId: r.treasury_id!,
        date: typeof r.refund_date === 'string' ? r.refund_date.slice(0, 10) : localIsoDate(r.refund_date),
        amountMinor: -BigInt(r.amount),
        currency: r.currency,
        kind: 'customer_refund' as const,
        documentId: r.id,
        number: r.refund_number,
        counterparty: r.name,
        description: r.reference,
        sequence: r.created_at.toISOString(),
      })),
    ];
  }

  /**
   * Totals in SQL (W10), with listMovements' filters: posted receipts in (a voided one is listed in and out again, so
   * it nets to 0), cheque collections in / their undos out, POS cash differences, marketplace fees out, refunds out.
   */
  async sumMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryTotal[]> {
    let receipts = db
      .selectFrom('payments_received as p')
      .select(['p.treasury_id', sql<string>`SUM(p.amount_amount)::text`.as('total')])
      .where('p.status', '=', 'posted')
      .where('p.treasury_id', 'is not', null)
      .where('p.payment_method', '!=', 'check')
      .groupBy('p.treasury_id');
    if (treasuryId) receipts = receipts.where('p.treasury_id', '=', treasuryId);

    let cheques = db
      .selectFrom('cheque_events as e')
      .innerJoin('payments_received as p', 'p.id', 'e.payment_received_id')
      .select(['e.treasury_id', sql<string>`SUM(CASE WHEN e.action = 'collected' THEN p.amount_amount ELSE -p.amount_amount END)::text`.as('total')])
      .where('e.action', 'in', ['collected', 'collection_reversed'])
      .where('e.treasury_id', 'is not', null)
      .groupBy('e.treasury_id');
    if (treasuryId) cheques = cheques.where('e.treasury_id', '=', treasuryId);

    let sessions = db
      .selectFrom('pos_sessions')
      .select(['treasury_id', sql<string>`SUM(variance_amount)::text`.as('total')])
      .where('status', '=', 'closed')
      .where('treasury_id', 'is not', null)
      .where('variance_amount', 'is not', null)
      .where('variance_amount', '<>', '0')
      .groupBy('treasury_id');
    if (treasuryId) sessions = sessions.where('treasury_id', '=', treasuryId);

    let fees = db
      .selectFrom('channel_settlement_lines as l')
      .innerJoin('channel_settlements as s', 's.id', 'l.channel_settlement_id')
      .innerJoin('sales_channels as ch', 'ch.id', 's.sales_channel_id')
      .select(['ch.treasury_id', sql<string>`(-SUM(l.amount))::text`.as('total')])
      .where('s.status', '=', 'posted')
      .where('l.kind', '=', 'fee')
      .where('ch.treasury_id', 'is not', null)
      .groupBy('ch.treasury_id');
    if (treasuryId) fees = fees.where('ch.treasury_id', '=', treasuryId);

    let refunds = db
      .selectFrom('customer_refunds as r')
      .select(['r.treasury_id', sql<string>`(-SUM(r.amount))::text`.as('total')])
      .where('r.status', '=', 'posted')
      .where('r.treasury_id', 'is not', null)
      .groupBy('r.treasury_id');
    if (treasuryId) refunds = refunds.where('r.treasury_id', '=', treasuryId);

    const rows = await Promise.all([receipts.execute(), cheques.execute(), sessions.execute(), fees.execute(), refunds.execute()]);
    return rows.flatMap((part) => toTotals(part));
  }
}
