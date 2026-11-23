import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { toIsoDay } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import {
  TreasuryMovementRegistry,
  type TreasuryMovement,
  type TreasuryMovementSource,
} from '../../../../shared/treasury/treasury-movements';

/** Purchases' money movements for the Treasury module: posted supplier payments (money out). */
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
      // Our cheque leaves the bank only when it clears.
      .where((eb) => eb.or([eb('p.payment_method', '!=', 'check'), eb('p.cheque_status', '=', 'cleared')]));
    if (treasuryId) payments = payments.where('p.treasury_id', '=', treasuryId);
    const rows = await payments.execute();
    return rows.flatMap((r) => [{
      treasuryId: r.treasury_id!,
      date: r.payment_method === 'check' && r.cheque_status_date ? String(r.cheque_status_date).slice(0, 10) : (r.payment_date ?? localIsoDate(r.created_at)),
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
      : [])]);
  }
}
