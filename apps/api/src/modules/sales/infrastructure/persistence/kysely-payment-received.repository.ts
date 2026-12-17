import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { PaymentsReceivedTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  PaymentReceivedRepository,
  CreatePaymentReceivedRow,
} from '../../application/ports/payment-received.repository';
import type {
  PaymentReceived,
  PaymentReceivedStatus,
  PaymentMethod,
  PaymentCheque,
} from '../../domain/payment-received.entity';
import { toIsoDay } from '../../../../shared/time/document-date-guard';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';

function toDomain(row: Selectable<PaymentsReceivedTable>): PaymentReceived {
  return {
    id: row.id,
    branchId: row.branch_id,
    paymentNumber: row.payment_number,
    customerId: row.customer_id,
    status: row.status as PaymentReceivedStatus,
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method as PaymentMethod,
    referenceNumber: row.reference_number,
    amount: Money.fromMinorUnits(BigInt(row.amount_amount), row.amount_currency),
    settlementDiscount: Money.fromMinorUnits(BigInt(row.settlement_discount_amount ?? '0'), row.amount_currency),
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    posSessionId: row.pos_session_id,
    treasuryId: row.treasury_id,
    collectedByRepId: row.collected_by_rep_id ?? null,
    cheque:
      row.payment_method === 'check'
        ? {
            number: row.cheque_number ?? null,
            bank: row.cheque_bank ?? null,
            dueDate: row.cheque_due_date ? String(row.cheque_due_date).slice(0, 10) : null,
            status: (row.cheque_status ?? null) as PaymentCheque['status'],
            statusDate: row.cheque_status_date ? String(row.cheque_status_date).slice(0, 10) : null,
            endorsedToPaymentId: row.cheque_endorsed_to_payment_id ?? null,
          }
        : null,
    voided: row.void_date
      ? { date: toIsoDay(row.void_date), reason: row.void_reason ?? '', at: row.voided_at ?? null, by: row.voided_by ?? null }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyPaymentReceivedRepository implements PaymentReceivedRepository {
  async list(db: Kysely<TenantDatabase>): Promise<PaymentReceived[]> {
    const rows = await db.selectFrom('payments_received').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listByCustomerId(db: Kysely<TenantDatabase>, customerId: string): Promise<PaymentReceived[]> {
    const rows = await db
      .selectFrom('payments_received')
      .selectAll()
      .where('customer_id', '=', customerId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<PaymentReceived | null> {
    const row = await db.selectFrom('payments_received').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreatePaymentReceivedRow): Promise<PaymentReceived> {
    const row = await db
      .insertInto('payments_received')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId, posSessionId: input.posSessionId, treasuryId: input.treasuryId }),
        id: randomUUID(),
        payment_number: input.paymentNumber,
        customer_id: input.customerId,
        status: 'draft',
        payment_date: input.paymentDate,
        payment_method: input.paymentMethod,
        reference_number: input.referenceNumber,
        amount_amount: input.amount.toMinorUnits().toString(),
        amount_currency: input.amount.currency,
        settlement_discount_amount: (input.settlementDiscount?.toMinorUnits() ?? 0n).toString(),
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        pos_session_id: input.posSessionId,
        treasury_id: input.treasuryId,
        collected_by_rep_id: input.collectedByRepId,
        cheque_number: input.cheque?.number ?? null,
        cheque_bank: input.cheque?.bank ?? null,
        cheque_due_date: input.cheque?.dueDate ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async setCollector(db: Kysely<TenantDatabase>, id: string, repId: string | null): Promise<PaymentReceived | null> {
    const row = await db
      .updateTable('payments_received')
      .set({ collected_by_rep_id: repId, updated_at: new Date() })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: PaymentReceivedStatus,
    expectedStatus?: PaymentReceivedStatus | PaymentReceivedStatus[],
  ): Promise<PaymentReceived | null> {
    const row = await db
      .updateTable('payments_received')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as PaymentReceivedStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('payments_received').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
