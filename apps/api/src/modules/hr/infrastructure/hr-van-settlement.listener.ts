import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventPayload } from '../../../shared/events/domain-event';
import { OnOutboxEvent } from '../../../shared/events/on-outbox-event.decorator';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { withTransaction } from '../../../database/tenant/transaction.util';
import {
  VAN_SETTLEMENT_CHARGED_TO_REP,
  VAN_SETTLEMENT_LOAN_WITHDRAWN,
  type VanSettlementChargedMetadata,
  type VanSettlementLoanWithdrawnMetadata,
} from '../../../shared/events/van-settlement-event';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { buildSchedule } from '../domain/loan';

/**
 * A van settlement's shortage charged to the rep (migration 0159; Inventory's VanSettlementsService — not
 * imported, CLAUDE.md §2.6) becomes one active loan on his employee, without a treasury: the settlement's own
 * entry already debited employee advances, so no loan money event is written here. Installments are deducted by
 * payroll like any loan (or paid back in cash). A voided settlement withdraws its loan — the settlement checked
 * nothing of it was paid; a payment recorded in between makes this fail visibly instead of losing money.
 */
@Injectable()
export class HrVanSettlementListener {
  private readonly logger = new Logger(HrVanSettlementListener.name);

  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly numbering: NumberingSequencesService,
  ) {}

  @OnOutboxEvent(VAN_SETTLEMENT_CHARGED_TO_REP, { requiresFeature: FEATURE_KEYS.HR })
  async handleCharged(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as VanSettlementChargedMetadata | undefined;
    if (!m?.amountMinorUnits) return;
    const db = this.connections.getClient(payload.schema);
    await withTransaction(db, async (trx) => {
      const existing = await trx.selectFrom('hr_loans').select('id').where('van_settlement_id', '=', m.settlementId).executeTakeFirst();
      if (existing) return;
      const amount = BigInt(m.amountMinorUnits);
      const schedule = buildSchedule(amount, { count: m.installments }, m.firstMonth);
      const { formatted } = await this.numbering.allocateNext(trx, 'employee_loan');
      const id = randomUUID();
      await trx
        .insertInto('hr_loans')
        .values({
          id,
          number: formatted,
          employee_id: m.employeeId,
          amount_minor: amount.toString(),
          currency: m.currency,
          first_month: m.firstMonth,
          reason: m.reason,
          created_by: payload.actorUserId ?? null,
          status: 'active',
          decided_by: payload.actorUserId ?? null,
          decided_at: new Date(),
          treasury_id: null,
          disbursed_on: m.date,
          disbursed_by: payload.actorUserId ?? null,
          van_settlement_id: m.settlementId,
        })
        .execute();
      await trx
        .insertInto('hr_loan_installments')
        .values(schedule.map((x, i) => ({ id: randomUUID(), loan_id: id, sequence: i + 1, due_month: x.month, amount_minor: x.amount.toString() })))
        .execute();
    });
  }

  @OnOutboxEvent(VAN_SETTLEMENT_LOAN_WITHDRAWN, { requiresFeature: FEATURE_KEYS.HR })
  async handleWithdrawn(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as VanSettlementLoanWithdrawnMetadata | undefined;
    if (!m?.settlementId) return;
    const db = this.connections.getClient(payload.schema);
    await withTransaction(db, async (trx) => {
      const loan = await trx.selectFrom('hr_loans').select(['id', 'number', 'status']).where('van_settlement_id', '=', m.settlementId).forUpdate().executeTakeFirst();
      if (!loan) {
        // The charge event is still waiting in the outbox: retry after it.
        throw new BusinessRuleError(`The loan of settlement ${m.number} is not recorded yet.`, { code: 'HR_LOAN.WRONG_STATUS' });
      }
      if (loan.status === 'voided') return;
      const paid = await trx
        .selectFrom('hr_loan_installments')
        .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('paid_minor'), eb.val('0')).as('paid'))
        .where('loan_id', '=', loan.id)
        .executeTakeFirstOrThrow();
      if (BigInt(paid.paid) > 0n) {
        throw new BusinessRuleError(`Loan ${loan.number} was partly paid — it can't be withdrawn.`, {
          code: 'VAN_SETTLEMENT.LOAN_PAID',
          params: { number: loan.number },
        });
      }
      await trx
        .updateTable('hr_loans')
        .set({ status: 'voided', void_date: m.voidDate, void_reason: m.reason, voided_at: new Date(), voided_by: payload.actorUserId ?? null })
        .where('id', '=', loan.id)
        .execute();
      this.logger.log(`Van settlement ${m.number} voided: loan ${loan.number} withdrawn.`);
    });
  }
}
