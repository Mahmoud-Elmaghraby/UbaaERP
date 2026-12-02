import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CancelTreasuryVoucherDto,
  CreateTreasuryVoucherDto,
  TreasuryVoucherDto,
  TreasuryVoucherKindDto,
  TreasuryVoucherQueryDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { OutboxWriterService } from '../../../shared/outbox/application/services/outbox-writer.service';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { TreasuryMovementRegistry } from '../../../shared/treasury/treasury-movements';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { SupervisorApprovalService } from '../../../shared/auth/supervisor-approval';
import { lockRowsForUpdate } from '../../../shared/persistence/row-locks';
import { localIsoDate } from '../../../shared/time/local-date';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import { branchCondition, type ListScope } from '../../../shared/list-scope/list-scope';
import type { PosCashMovementDto, PosCashMovementRowDto } from '@erp-platform/contracts';
import { resolveBranchId } from '../../../shared/branches/branch-resolver';
import { assertDocumentDate, toIsoDay } from '../../../shared/time/document-date-guard';
import { assertTreasuryAccess } from '../../../shared/treasury/treasury-access';

export const TREASURY_VOUCHER_POSTED = 'treasury.voucher.posted';
export const TREASURY_VOUCHER_CANCELLED = 'treasury.voucher.cancelled';

const NUMBERING: Record<TreasuryVoucherKindDto, string> = {
  expense: 'treasury_expense',
  income: 'treasury_income',
  transfer: 'treasury_transfer',
};

/** Outbox metadata of both voucher events (Accounting posts / reverses it). */
export interface TreasuryVoucherEventMetadata {
  kind: TreasuryVoucherKindDto;
  voucherNumber: string;
  voucherDate: string;
  treasuryId: string;
  toTreasuryId: string | null;
  categoryId: string | null;
  categoryName: string | null;
  /** The item's own chart account at posting time (null → Accounting reports the missing mapping). */
  categoryAccountId: string | null;
  amount: { amountMinorUnits: string; currency: string };
  description: string | null;
  /** Migration 0138: cost centre for the expense / income line (absent on older events). */
  costCenterId?: string | null;
}

/**
 * Expense voucher (سند صرف مصروف), other-income receipt (سند قبض إيراد) and
 * transfer between treasuries (تحويل). Posted on creation — a mistake is
 * corrected by cancelling (with a reason) and recording a new one, so the
 * history never changes silently. Each posting/cancellation writes an
 * outbox event in the same transaction (CLAUDE.md §2.7); Accounting, when
 * enabled, turns it into a journal entry.
 */
@Injectable()
export class TreasuryVouchersService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly outbox: OutboxWriterService,
    private readonly movements: TreasuryMovementRegistry,
    private readonly approvals: SupervisorApprovalService,
  ) {}

  /**
   * `branchIds` (a branch-limited user): the vouchers of their branches plus the transfers sent into
   * their treasuries from elsewhere (gap #102 — the shop sees what HQ sent it, HQ what the shop sent).
   */
  async list(db: Kysely<TenantDatabase>, query: TreasuryVoucherQueryDto, branchIds: string[] | null = null): Promise<TreasuryVoucherDto[]> {
    let q = this.baseQuery(db);
    if (branchIds) {
      q = q.where((eb) => eb.or([eb('v.branch_id', 'in', branchIds), eb('tt.branch_id', 'in', branchIds)]));
    }
    if (query.kind) q = q.where('v.kind', '=', query.kind);
    if (query.treasuryId) {
      const id = query.treasuryId;
      q = q.where((eb) => eb.or([eb('v.treasury_id', '=', id), eb('v.to_treasury_id', '=', id)]));
    }
    if (query.categoryId) q = q.where('v.category_id', '=', query.categoryId);
    const from = query.fromDate ?? query.from;
    const to = query.toDate ?? query.to;
    if (from) q = q.where('v.voucher_date', '>=', from);
    if (to) q = q.where('v.voucher_date', '<=', to);
    const rows = await q.orderBy('v.voucher_date', 'desc').orderBy('v.created_at', 'desc').execute();
    return rows.map(toDto);
  }

  /**
   * One page of the vouchers (gap #59 — replaces the old silent 1,000-row cap): newest voucher date first; tab =
   * kind of the posted vouchers, or cancelled; treasury (either side), item, date, branch, search; totals of the whole
   * filtered result (cancelled ones count 0). A branch-limited user sees their branches' vouchers plus the transfers
   * sent into their treasuries (gap #102), as in the plain list.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: TreasuryVoucherQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<TreasuryVoucherDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    const ofBranches = (branchIds: string[]) =>
      sql<boolean>`(${branchCondition({ branchIds, mainBranchId: scope.mainBranchId }, 'd.branch_id')} OR tt.branch_id = ANY(${branchIds}::uuid[]))`;
    if (scope.branchIds) narrow.push(ofBranches(scope.branchIds));
    if (query.branchId) narrow.push(ofBranches([query.branchId]));
    if (query.kind) narrow.push(sql<boolean>`d.kind = ${query.kind}`);
    if (query.treasuryId) narrow.push(sql<boolean>`(d.treasury_id = ${query.treasuryId}::uuid OR d.to_treasury_id = ${query.treasuryId}::uuid)`);
    if (query.categoryId) narrow.push(sql<boolean>`d.category_id = ${query.categoryId}::uuid`);
    const result = await pageDocuments<VoucherRow>(
      db,
      VOUCHER_LIST,
      { status: query.status, fromDate: query.fromDate ?? query.from, toDate: query.toDate ?? query.to, q: query.q, narrow },
      scope,
      paging,
    );
    return { ...result, rows: result.rows.map(toDto) };
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<TreasuryVoucherDto> {
    const row = await this.baseQuery(db).where('v.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('TREASURY_VOUCHER', id);
    return toDto(row);
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: CreateTreasuryVoucherDto,
    context: { schema: string; actorUserId: string | null },
    options: { posSessionId?: string | null } = {},
  ): Promise<TreasuryVoucherDto> {
    const treasury = await this.usableTreasury(db, input.treasuryId);
    // Gap #104: income comes into the treasury, an expense / transfer goes out of it. The transfer's
    // destination needs no right (any branch may send cash to HQ, gap #102). A POS drawer movement is
    // checked by createForPosDrawer (supervisor approval, the approver's own right).
    if (!options.posSessionId) {
      await assertTreasuryAccess(db, context.actorUserId, treasury.id, input.kind === 'income' ? 'deposit' : 'withdraw');
    }
    let toTreasuryId: string | null = null;
    let category: { id: string; name: string; chart_of_account_id: string | null } | null = null;
    let custodyTarget: TreasuryRow | null = null;

    if (input.kind === 'transfer') {
      if (!input.toTreasuryId || input.toTreasuryId === input.treasuryId) {
        throw new BusinessRuleError('A transfer needs two different treasuries.', { code: 'TREASURY_VOUCHER.TRANSFER_SAME_TREASURY' });
      }
      const target = await this.usableTreasury(db, input.toTreasuryId);
      if (target.currency !== treasury.currency) {
        throw new BusinessRuleError('Transfers between currencies are not supported.', {
          code: 'TREASURY_VOUCHER.TRANSFER_CURRENCY',
          params: { from: treasury.currency, to: target.currency },
        });
      }
      toTreasuryId = target.id;
      if (target.kind === 'custody') custodyTarget = target;
    } else {
      const row = await db
        .selectFrom('treasury_categories')
        .select(['id', 'name', 'kind', 'is_active', 'chart_of_account_id'])
        .where('id', '=', input.categoryId!)
        .executeTakeFirst();
      if (!row) throw entityNotFound('TREASURY_CATEGORY', input.categoryId);
      if (row.kind !== input.kind || !row.is_active) {
        throw new BusinessRuleError(`Item "${row.name}" can't be used on this voucher.`, {
          code: 'TREASURY_CATEGORY.WRONG_KIND',
          params: { name: row.name },
        });
      }
      category = row;
    }
    // An expense / income takes the cost centre given, else a custody's own (migration 0138).
    const costCenterId =
      input.kind === 'transfer' ? null : (input.costCenterId ?? (treasury.kind === 'custody' ? treasury.cost_center_id : null));

    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      // A voucher posts the moment it is saved: no future date (unless the settings allow it) and
      // never inside a closed accounting period.
      await assertDocumentDate(trx, input.voucherDate, { future: true });
      // An expense paid from a custody may go past what it holds: the holder paid the rest from his
      // own pocket, so the custody goes negative = owed to him, settled by a transfer into it.
      const overspendAllowed = treasury.kind === 'custody' && input.kind === 'expense';
      if (input.kind !== 'income' && !overspendAllowed) await this.movements.assertCanWithdraw(trx, treasury.id, BigInt(input.amountMinorUnits));
      if (custodyTarget) await this.assertCustodyFunding(trx, custodyTarget, BigInt(input.amountMinorUnits));
      const number = await this.numbering.allocateNext(trx, NUMBERING[input.kind], null);
      await trx
        .insertInto('treasury_vouchers')
        .values({
          id,
          voucher_number: number.formatted,
          kind: input.kind,
          voucher_date: input.voucherDate,
          treasury_id: treasury.id,
          to_treasury_id: toTreasuryId,
          branch_id: await resolveBranchId(trx, {
            branchId: input.kind === 'transfer' ? null : input.branchId,
            posSessionId: options.posSessionId,
            treasuryId: treasury.id,
          }),
          category_id: category?.id ?? null,
          cost_center_id: costCenterId,
          amount: input.amountMinorUnits,
          currency: treasury.currency,
          counterparty: input.counterparty ?? null,
          description: input.description ?? null,
          reference: input.reference ?? null,
          created_by_user_id: context.actorUserId,
          pos_session_id: options.posSessionId ?? null,
        })
        .execute();
      await this.writeEvent(trx, TREASURY_VOUCHER_POSTED, context, id, {
        kind: input.kind,
        voucherNumber: number.formatted,
        voucherDate: input.voucherDate,
        treasuryId: treasury.id,
        toTreasuryId,
        categoryId: category?.id ?? null,
        categoryName: category?.name ?? null,
        categoryAccountId: category?.chart_of_account_id ?? null,
        amount: { amountMinorUnits: input.amountMinorUnits, currency: treasury.currency },
        description: input.description ?? null,
        costCenterId,
      });
    });
    return this.getById(db, id);
  }

  async cancel(
    db: Kysely<TenantDatabase>,
    id: string,
    input: CancelTreasuryVoucherDto,
    context: { schema: string; actorUserId: string | null },
  ): Promise<TreasuryVoucherDto> {
    await withTransaction(db, async (trx) => {
      const row = await trx.selectFrom('treasury_vouchers').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!row) throw entityNotFound('TREASURY_VOUCHER', id);
      if (row.status === 'cancelled') {
        throw new BusinessRuleError('The voucher is already cancelled.', { code: 'TREASURY_VOUCHER.ALREADY_CANCELLED' });
      }
      // Cancelling needs the same right as recording it (gap #104); a drawer movement, the shift's rules.
      if (!row.pos_session_id) {
        await assertTreasuryAccess(trx, context.actorUserId, row.treasury_id, row.kind === 'income' ? 'deposit' : 'withdraw');
      }
      if (row.pos_session_id) {
        const session = await trx.selectFrom('pos_sessions').select('status').where('id', '=', row.pos_session_id).executeTakeFirst();
        // A closed shift's cash count is final.
        if (session?.status === 'closed') {
          throw new BusinessRuleError('This movement belongs to a closed POS shift.', { code: 'TREASURY_VOUCHER.POS_SESSION_CLOSED' });
        }
      }
      // The reversal is dated the day of cancelling, or the voucher's own date if that is later.
      const today = localIsoDate();
      const voucherDate = toIsoDay(row.voucher_date);
      await assertDocumentDate(trx, voucherDate > today ? voucherDate : today);
      // Undoing money that came in takes it back out of the treasury that received it.
      const receiver = row.kind === 'income' ? row.treasury_id : row.kind === 'transfer' ? row.to_treasury_id : null;
      await this.movements.assertCanWithdraw(trx, receiver, BigInt(row.amount));
      await trx
        .updateTable('treasury_vouchers')
        .set({ status: 'cancelled', cancelled_at: new Date(), cancel_reason: input.reason, updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      const category = row.category_id
        ? await trx.selectFrom('treasury_categories').select(['name', 'chart_of_account_id']).where('id', '=', row.category_id).executeTakeFirst()
        : undefined;
      await this.writeEvent(trx, TREASURY_VOUCHER_CANCELLED, context, id, {
        kind: row.kind as TreasuryVoucherKindDto,
        voucherNumber: row.voucher_number,
        voucherDate: row.voucher_date,
        treasuryId: row.treasury_id,
        toTreasuryId: row.to_treasury_id,
        categoryId: row.category_id,
        categoryName: category?.name ?? null,
        categoryAccountId: category?.chart_of_account_id ?? null,
        amount: { amountMinorUnits: row.amount, currency: row.currency },
        description: input.reason,
        // The reversal carries the same cost centre as the posting, or cost-centre reports keep the cost.
        costCenterId: row.cost_center_id,
      });
    });
    return this.getById(db, id);
  }

  /**
   * Cash in / out of a POS drawer during its shift (migration 0113): an
   * expense paid from the drawer, cash sent to the safe / bank, or change
   * brought in. Recorded as ordinary vouchers tagged with the shift, so the
   * shift's expected cash counts them. Taking cash out needs a supervisor.
   */
  async createForPosDrawer(
    db: Kysely<TenantDatabase>,
    sessionId: string,
    input: PosCashMovementDto,
    context: { schema: string; actorUserId: string | null; permissions: readonly string[] },
  ): Promise<TreasuryVoucherDto> {
    return withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'pos_sessions', [sessionId]);
      const session = await trx
        .selectFrom('pos_sessions')
        .select(['id', 'status', 'cashier_user_id', 'treasury_id', 'currency', 'branch_id'])
        .where('id', '=', sessionId)
        .executeTakeFirst();
      if (!session) throw entityNotFound('POS_SESSION', sessionId);
      if (session.status !== 'open') {
        throw new BusinessRuleError('Only an open shift has a drawer to move cash in or out of.', { code: 'POS_SALE.SESSION_NOT_OPEN', params: { id: sessionId, status: session.status } });
      }
      if (!SupervisorApprovalService.canSupervise(context.permissions) && session.cashier_user_id !== context.actorUserId) {
        throw new BusinessRuleError('This shift belongs to another cashier.', { code: 'POS_SALE.NOT_YOUR_SESSION', params: { id: sessionId } });
      }
      if (!session.treasury_id) {
        throw new BusinessRuleError('This shift has no cash box.', { code: 'TREASURY_VOUCHER.POS_NO_DRAWER' });
      }
      if (input.amount.currency !== session.currency) {
        throw new BusinessRuleError('Drawer cash is in the shift currency.', { code: 'POS_SALE.SESSION_CURRENCY_MISMATCH', params: { currency: session.currency } });
      }
      // Gap #97: bringing cash in from a treasury takes it out of that treasury — a supervisor approves it,
      // the treasury must be one of the shift's branch, and the approver must hold the right to withdraw
      // from it (gap #104). Cash out of the drawer needs a supervisor as before.
      if (input.kind === 'from_treasury') {
        const source = await trx
          .selectFrom('treasuries')
          .select(['id', 'name', 'branch_id'])
          .where('id', '=', requiredId(input.otherTreasuryId, 'otherTreasuryId'))
          .executeTakeFirst();
        if (!source) throw entityNotFound('TREASURY', input.otherTreasuryId);
        const shiftBranch = session.branch_id ?? (await resolveBranchId(trx, { treasuryId: session.treasury_id }));
        if (source.branch_id !== shiftBranch) {
          throw new BusinessRuleError(`Treasury "${source.name}" belongs to another branch.`, {
            code: 'TREASURY_VOUCHER.POS_SOURCE_OTHER_BRANCH',
            params: { name: source.name },
          });
        }
      }
      const approverId = await this.approvals.approve(trx, context.schema, {
        action: input.kind === 'from_treasury' ? 'cash_in' : 'cash_out',
        pin: input.approvalPin,
        actorUserId: context.actorUserId,
        actorPermissions: context.permissions,
        posSessionId: sessionId,
        details: { kind: input.kind, amount: input.amount, otherTreasuryId: input.otherTreasuryId ?? null },
      });
      if (input.kind === 'from_treasury') await assertTreasuryAccess(trx, approverId, input.otherTreasuryId!, 'withdraw');
      const common = {
        voucherDate: localIsoDate(new Date()),
        amountMinorUnits: input.amount.amountMinorUnits,
        description: input.description ?? null,
      };
      const voucher: CreateTreasuryVoucherDto =
        input.kind === 'expense'
          ? { ...common, kind: 'expense', treasuryId: session.treasury_id, categoryId: requiredId(input.categoryId, 'categoryId') }
          : input.kind === 'to_treasury'
            ? { ...common, kind: 'transfer', treasuryId: session.treasury_id, toTreasuryId: requiredId(input.otherTreasuryId, 'otherTreasuryId') }
            : { ...common, kind: 'transfer', treasuryId: requiredId(input.otherTreasuryId, 'otherTreasuryId'), toTreasuryId: session.treasury_id };
      return this.create(trx, voucher, context, { posSessionId: sessionId });
    });
  }

  async listForPosDrawer(db: Kysely<TenantDatabase>, sessionId: string): Promise<PosCashMovementRowDto[]> {
    const session = await db.selectFrom('pos_sessions').select('treasury_id').where('id', '=', sessionId).executeTakeFirst();
    if (!session) throw entityNotFound('POS_SESSION', sessionId);
    const rows = await this.baseQuery(db).where('v.pos_session_id', '=', sessionId).orderBy('v.created_at', 'desc').execute();
    return rows.map((row) => {
      const kind = row.kind === 'expense' ? 'expense' : row.to_treasury_id === session.treasury_id ? 'from_treasury' : 'to_treasury';
      return {
        id: row.id,
        voucherNumber: row.voucher_number,
        kind,
        status: row.status as 'posted' | 'cancelled',
        amount: { amountMinorUnits: row.amount, currency: row.currency },
        categoryName: row.category_name,
        otherTreasuryName: kind === 'from_treasury' ? row.treasury_name : kind === 'to_treasury' ? row.to_treasury_name : null,
        description: row.description,
        createdAt: row.created_at,
      };
    });
  }

  /**
   * What the drawer screen offers: active expense items, the treasuries cash may be sent to (any of the
   * shift's currency — the safe at HQ included, gap #102) and the ones cash may be brought from (the
   * shift's branch only, gap #97; the approving supervisor's right is checked when it is recorded).
   */
  async posDrawerOptions(db: Kysely<TenantDatabase>, sessionId: string) {
    const session = await db
      .selectFrom('pos_sessions')
      .select(['treasury_id', 'currency', 'branch_id'])
      .where('id', '=', sessionId)
      .executeTakeFirst();
    if (!session) throw entityNotFound('POS_SESSION', sessionId);
    const shiftBranch = session.branch_id ?? (await resolveBranchId(db, { treasuryId: session.treasury_id }));
    const [categories, treasuries] = await Promise.all([
      db.selectFrom('treasury_categories').select(['id', 'name']).where('kind', '=', 'expense').where('is_active', '=', true).orderBy('name').execute(),
      db
        .selectFrom('treasuries as t')
        .innerJoin('branches as b', 'b.id', 't.branch_id')
        .select(['t.id', 't.name', 't.kind', 't.branch_id as branchId', 'b.name as branchName'])
        .where('t.is_active', '=', true)
        .where('t.currency', '=', session.currency)
        .where('t.id', '!=', session.treasury_id ?? '00000000-0000-0000-0000-000000000000')
        .where('t.kind', '!=', 'custody')
        .orderBy('t.name')
        .execute(),
    ]);
    const strip = ({ id, name, kind, branchName }: (typeof treasuries)[number]) => ({ id, name, kind, branchName });
    return {
      categories,
      destinations: treasuries.map(strip),
      sources: treasuries.filter((t) => t.branchId === shiftBranch).map(strip),
    };
  }

  /**
   * Gap #102: where a transfer may go — every active treasury of the company (cash to HQ from a shop),
   * with its branch name. Rows carry no branchId, so the branch filter keeps them all.
   */
  async transferTargets(db: Kysely<TenantDatabase>) {
    const rows = await db
      .selectFrom('treasuries as t')
      .innerJoin('branches as b', 'b.id', 't.branch_id')
      .select(['t.id', 't.code', 't.name', 't.kind', 't.currency', 'b.name as branchName'])
      .where('t.is_active', '=', true)
      .orderBy('b.is_main', 'desc')
      .orderBy('b.name')
      .orderBy('t.code')
      .execute();
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, kind: r.kind, currency: r.currency, branchName: r.branchName }));
  }

  /**
   * Custody (عهدة, migration 0138): a new funding is refused while the employee still holds an
   * unsettled one (unless it is a standing float that allows top-ups), and the balance after it
   * may not pass the custody's limit. Locks the custody row so two fundings can't race.
   */
  private async assertCustodyFunding(
    trx: Kysely<TenantDatabase>,
    custody: { id: string; name: string; currency: string; custody_limit_amount: string | null; allow_top_up: boolean },
    amountMinor: bigint,
  ): Promise<void> {
    const row = await trx
      .selectFrom('treasuries')
      .select('opening_balance_amount')
      .where('id', '=', custody.id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const movements = await this.movements.list(trx, custody.id);
    const balance = movements.reduce((sum, m) => sum + m.amountMinor, BigInt(row.opening_balance_amount));
    if (balance > 0n && !custody.allow_top_up) {
      throw new BusinessRuleError(`Custody "${custody.name}" still holds an unsettled amount.`, {
        code: 'TREASURY.CUSTODY_UNSETTLED',
        params: { name: custody.name, balance: formatMinor(balance), currency: custody.currency },
      });
    }
    if (custody.custody_limit_amount !== null && balance + amountMinor > BigInt(custody.custody_limit_amount)) {
      throw new BusinessRuleError(`Custody "${custody.name}" would pass its limit.`, {
        code: 'TREASURY.CUSTODY_LIMIT_EXCEEDED',
        params: { name: custody.name, limit: formatMinor(BigInt(custody.custody_limit_amount)), currency: custody.currency },
      });
    }
  }

  private async usableTreasury(db: Kysely<TenantDatabase>, id: string): Promise<TreasuryRow> {
    const row = await db
      .selectFrom('treasuries')
      .select(['id', 'name', 'currency', 'is_active', 'kind', 'cost_center_id', 'custody_limit_amount', 'allow_top_up'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw entityNotFound('TREASURY', id);
    if (!row.is_active) {
      throw new BusinessRuleError(`Treasury "${row.name}" is inactive.`, { code: 'TREASURY.INACTIVE', params: { name: row.name } });
    }
    return row;
  }

  private writeEvent(
    trx: Kysely<TenantDatabase>,
    eventType: string,
    context: { schema: string; actorUserId: string | null },
    id: string,
    metadata: TreasuryVoucherEventMetadata,
  ): Promise<void> {
    return this.outbox.write(trx, eventType, {
      schema: context.schema,
      entityType: 'treasury_voucher',
      entityId: id,
      action: eventType === TREASURY_VOUCHER_POSTED ? 'posted' : 'cancelled',
      actorUserId: context.actorUserId,
      occurredAt: new Date(),
      metadata: metadata as unknown as Record<string, unknown>,
    });
  }

  private baseQuery(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('treasury_vouchers as v')
      .innerJoin('treasuries as t', 't.id', 'v.treasury_id')
      .leftJoin('treasuries as tt', 'tt.id', 'v.to_treasury_id')
      .leftJoin('treasury_categories as c', 'c.id', 'v.category_id')
      .selectAll('v')
      .select(['t.name as treasury_name', 'tt.name as to_treasury_name', 'c.name as category_name']);
  }
}

/**
 * The vouchers list in SQL (gap #59); `d` = treasury_vouchers. The tab ("status") is the kind of a posted voucher, or
 * 'cancelled'; the branch limit is a condition of page() (it also reaches incoming transfers).
 */
const VOUCHER_LIST: DocumentListSpec = {
  from:
    'treasury_vouchers d JOIN treasuries t ON t.id = d.treasury_id LEFT JOIN treasuries tt ON tt.id = d.to_treasury_id ' +
    'LEFT JOIN treasury_categories c ON c.id = d.category_id',
  extraColumns: 't.name AS treasury_name, tt.name AS to_treasury_name, c.name AS category_name',
  dateExpr: 'd.voucher_date',
  branchColumn: null,
  searchColumns: ['d.voucher_number', 'd.counterparty', 'd.description', 'd.reference', 'c.name', 't.name', 'tt.name'],
  statusExpr: "CASE WHEN d.status = 'cancelled' THEN 'cancelled' ELSE d.kind END",
  orderBy: 'd.voucher_date DESC, d.created_at DESC, d.id DESC',
  money: { amount: "CASE WHEN d.status = 'cancelled' THEN 0 ELSE d.amount END", currency: 'd.currency' },
};

type TreasuryRow = {
  id: string;
  name: string;
  currency: string;
  is_active: boolean;
  kind: string;
  cost_center_id: string | null;
  custody_limit_amount: string | null;
  allow_top_up: boolean;
};

type VoucherRow = {
  id: string;
  branch_id: string | null;
  voucher_number: string;
  kind: string;
  status: string;
  voucher_date: string;
  treasury_id: string;
  treasury_name: string;
  to_treasury_id: string | null;
  to_treasury_name: string | null;
  category_id: string | null;
  category_name: string | null;
  cost_center_id: string | null;
  amount: string;
  currency: string;
  counterparty: string | null;
  description: string | null;
  reference: string | null;
  created_at: Date;
  cancelled_at: Date | null;
  cancel_reason: string | null;
};

function toDto(row: VoucherRow): TreasuryVoucherDto {
  return {
    id: row.id,
    branchId: row.branch_id,
    voucherNumber: row.voucher_number,
    kind: row.kind as TreasuryVoucherKindDto,
    status: row.status as 'posted' | 'cancelled',
    voucherDate: row.voucher_date,
    treasuryId: row.treasury_id,
    treasuryName: row.treasury_name,
    toTreasuryId: row.to_treasury_id,
    toTreasuryName: row.to_treasury_name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    costCenterId: row.cost_center_id,
    amount: { amountMinorUnits: row.amount, currency: row.currency },
    counterparty: row.counterparty,
    description: row.description,
    reference: row.reference,
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at,
    cancelReason: row.cancel_reason,
  };
}

function requiredId(value: string | null | undefined, field: string): string {
  if (!value) throw new BusinessRuleError(`${field} is required for this movement.`, { code: 'TREASURY_VOUCHER.POS_FIELD_REQUIRED', params: { field } });
  return value;
}

function formatMinor(value: bigint): string {
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}
