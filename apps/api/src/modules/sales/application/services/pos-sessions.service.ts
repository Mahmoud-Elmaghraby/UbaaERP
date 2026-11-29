import { resolvePaymentTreasury } from '../../../../shared/treasury/treasury-reader';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { POS_SESSION_REPOSITORY, type PosSessionRepository } from '../ports/pos-session.repository';
import type {
  ClosePosSessionInput,
  OpenPosSessionInput,
  PosSession,
  PosSessionFilters,
  PosSessionReport,
} from '../../domain/pos-session.entity';
import { BusinessRuleError, isPostgresForeignKeyViolation } from '../errors';
import { entityNotFound, statusChanged } from '../../../../shared/errors/entity-errors';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';

/**
 * POS Cash Sessions (CLAUDE.md §10 — step 4, Sales — POS feature, Stage
 * 1 of claude/sales-pos-research.md). The one genuinely new domain
 * concept the POS feature needs — everything else in the research doc
 * either reuses existing Sales documents (Stage 3's checkout
 * orchestration) or is a small additive field (Stage 2's discounts).
 *
 * open()/close() is a two-step lifecycle, same shape as every other
 * draft->posted-style Sales document, except the "posting" here
 * (close()) is what makes this session's numbers a closed historical
 * fact — see migration 0059's comment on why expected/counted/variance
 * are stored, not derived, from that point on.
 *
 * close() is a financial event (CLAUDE.md §5): a non-zero variance
 * must post a real journal entry (Cash Over/Short), so — exactly like
 * SalesInvoicesService.post()/PaymentsReceivedService.post() — the
 * outbox record is written in the SAME transaction as the status flip,
 * via OutboxWriterService, not the plain Event Bus. AccountingAuto-
 * PostingListeners.handlePosSessionClosed() (accounting-auto-posting.
 * listeners.ts) is the consumer; it does nothing when variance is zero.
 *
 * close() therefore needs `schema` and `actorUserId` as real
 * parameters, the same deliberate exception every other Outbox-writing
 * Sales service method makes.
 */
@Injectable()
export class PosSessionsService {
  constructor(
    @Inject(POS_SESSION_REPOSITORY) private readonly repository: PosSessionRepository,
    private readonly outboxWriter: OutboxWriterService,
  ) {}

  list(db: Kysely<TenantDatabase>, filters?: PosSessionFilters): Promise<PosSession[]> {
    return this.repository.list(db, filters);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<PosSession> {
    const session = await this.repository.findById(db, id);
    if (!session) throw entityNotFound('POS_SESSION', id);
    return session;
  }

  getOpenForCashier(db: Kysely<TenantDatabase>, cashierUserId: string): Promise<PosSession | null> {
    return this.repository.findOpenByCashierId(db, cashierUserId);
  }

  /** One open session per cashier at a time — same rule the migration's own partial UNIQUE index enforces at the DB layer; checked here first so the failure is a clean BusinessRuleError, not a raw constraint violation. */
  async open(db: Kysely<TenantDatabase>, input: OpenPosSessionInput): Promise<PosSession> {
    const existing = await this.repository.findOpenByCashierId(db, input.cashierUserId);
    if (existing) {
      throw new BusinessRuleError(
        `This cashier already has an open POS session ("${existing.id}", opened ${existing.openedAt.toISOString()}). Close it before opening a new one.`,
        {
          code: 'POS_SESSION.CASHIER_ALREADY_HAS_OPEN_SESSION',
          params: { sessionId: existing.id, openedAt: existing.openedAt.toISOString() },
        },
      );
    }
    if (input.openingCashAmount.isNegative()) {
      throw new BusinessRuleError('Opening cash amount cannot be negative.', {
        code: 'POS_SESSION.OPENING_CASH_NEGATIVE',
      });
    }
    if (!input.warehouseId) {
      throw new BusinessRuleError(
        'A warehouse must be selected to open a POS session (Stage 3 checkout delivers stock from it).',
        { code: 'POS_SESSION.WAREHOUSE_REQUIRED' },
      );
    }
    const treasuryId =
      (await resolvePaymentTreasury(db, {
        treasuryId: input.treasuryId,
        paymentMethod: 'cash',
        currency: input.openingCashAmount.currency,
        // The cashier takes the sales cash into this drawer (gap #104); with none chosen, the shift's
        // branch default (gap #101).
        userId: input.cashierUserId,
        direction: 'deposit',
        branchId: await resolveBranchId(db, { warehouseId: input.warehouseId }),
      })) ?? null;
    try {
      return await this.repository.create(db, { ...input, treasuryId });
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw entityNotFound('WAREHOUSE', input.warehouseId);
      }
      throw err;
    }
  }

  /**
   * Closes a session: computes expected_cash_amount (opening float +
   * cash tenders recorded during the session — see the repository
   * port's own comment on why this is honestly just the opening float
   * until Stage 3 exists), variance_amount = counted - expected, then
   * atomically flips status to 'closed' and — if variance is non-zero —
   * writes the 'sales.pos_session.closed' outbox record in the same
   * transaction.
   */
  async close(
    db: Kysely<TenantDatabase>,
    id: string,
    input: ClosePosSessionInput,
    schema: string,
    actorUserId: string | null,
    options: { canSupervise?: boolean } = {},
  ): Promise<PosSession> {
    const existing = await this.getById(db, id);
    if (existing.status !== 'open') {
      throw new BusinessRuleError(`Cannot close POS session "${id}" — it is already "${existing.status}".`, {
        code: 'POS_SESSION.NOT_CLOSABLE',
        params: { id, status: existing.status },
      });
    }
    if (input.countedCashAmount.isNegative()) {
      throw new BusinessRuleError('Counted cash amount cannot be negative.', {
        code: 'POS_SESSION.COUNTED_CASH_NEGATIVE',
      });
    }

    if (!options.canSupervise && actorUserId !== null && existing.cashierUserId !== actorUserId) {
      throw new BusinessRuleError(`POS session "${id}" belongs to another cashier.`, {
        code: 'POS_SALE.NOT_YOUR_SESSION',
        params: { id },
      });
    }

    return withTransaction(db, async (trx) => {
      // Locked first, so a sale finishing right now is either counted here or refused (session closed).
      await lockRowsForUpdate(trx, 'pos_sessions', [id]);
      const current = await this.repository.findById(trx, id);
      if (!current || current.status !== 'open') throw statusChanged('POS_SESSION', id);
      const expectedCashAmount = await this.expectedCash(trx, existing);
      const varianceAmount = input.countedCashAmount.subtract(expectedCashAmount);

      const closed = await this.repository.close(trx, id, {
        expectedCashAmount,
        countedCashAmount: input.countedCashAmount,
        varianceAmount,
        notes: input.notes ?? existing.notes ?? null,
        closedAt: new Date(),
      });
      if (!closed) throw entityNotFound('POS_SESSION', id);

      if (!varianceAmount.isZero()) {
        await this.outboxWriter.write(trx, 'sales.pos_session.closed', {
          schema,
          entityType: 'pos_session',
          entityId: id,
          action: 'closed',
          actorUserId,
          metadata: {
            cashierUserId: existing.cashierUserId,
            treasuryId: existing.treasuryId,
            varianceAmount: {
              amountMinorUnits: varianceAmount.toMinorUnits().toString(),
              currency: varianceAmount.currency,
            },
          },
          occurredAt: new Date(),
        });
      }

      return closed;
    });
  }

  /**
   * POS Stage 5 — X Report (session still 'open') / Z Report (session 'closed'), same
   * computation and shape either way — see `PosSessionReport`'s own doc comment
   * (pos-session.entity.ts) for exactly why and what differs between the two states.
   */
  async getReport(db: Kysely<TenantDatabase>, id: string): Promise<PosSessionReport> {
    const session = await this.getById(db, id);
    const currency = session.openingCashAmount.currency;

    const [tenderTotals, salesTotals, drawer] = await Promise.all([
      this.repository.sumTendersByMethodForSession(db, id),
      this.repository.countAndSumSalesForSession(db, id),
      this.repository.drawerFlowsForSession(db, id),
    ]);

    const tendersByMethod = tenderTotals.map((row) => ({
      paymentMethod: row.paymentMethod,
      amount: Money.fromMinorUnits(BigInt(row.totalMinorUnits), currency),
    }));
    const totalSalesAmount = salesTotals.totalMinorUnits
      ? Money.fromMinorUnits(BigInt(salesTotals.totalMinorUnits), currency)
      : Money.zero(currency);

    let expectedCashAmount: Money;
    let countedCashAmount: Money | null;
    let varianceAmount: Money | null;
    if (session.status === 'closed') {
      // A closed session's figures are stored, immutable historical facts (migration
      // 0059's own comment) — never recomputed here, exactly like close() itself.
      expectedCashAmount = session.expectedCashAmount ?? Money.zero(currency);
      countedCashAmount = session.countedCashAmount;
      varianceAmount = session.varianceAmount;
    } else {
      expectedCashAmount = await this.expectedCash(db, session);
      countedCashAmount = null;
      varianceAmount = null;
    }

    return {
      session,
      salesCount: salesTotals.salesCount,
      totalSalesAmount,
      tendersByMethod,
      cashRefundsAmount: Money.fromMinorUnits(drawer.cashRefunds, currency),
      cashInAmount: Money.fromMinorUnits(drawer.cashIn, currency),
      cashOutAmount: Money.fromMinorUnits(drawer.cashOut, currency),
      returnsCount: drawer.returnsCount,
      expectedCashAmount,
      countedCashAmount,
      varianceAmount,
      generatedAt: new Date(),
    };
  }

  /** Opening float + cash sales − cash refunds + cash brought in − cash taken out (expenses, to the safe). */
  private async expectedCash(db: Kysely<TenantDatabase>, session: PosSession): Promise<Money> {
    const currency = session.openingCashAmount.currency;
    const [cashTenders, drawer] = await Promise.all([
      this.repository.sumCashTendersForSession(db, session.id),
      this.repository.drawerFlowsForSession(db, session.id),
    ]);
    const net = BigInt(cashTenders ?? 0) - drawer.cashRefunds + drawer.cashIn - drawer.cashOut;
    return session.openingCashAmount.add(Money.fromMinorUnits(net, currency));
  }
}
