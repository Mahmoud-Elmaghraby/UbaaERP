import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Kysely, Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type {
  AmortisationLineDto,
  AmortisationRunResultDto,
  AmortisationScheduleDetailDto,
  AmortisationScheduleDto,
  SaveAmortisationScheduleDto,
} from '@erp-platform/contracts';
import type { AmortisationSchedulesTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { localIsoDate } from '../../../../shared/time/local-date';
import { DomainError } from '../../../../shared/errors/domain-errors';
import { formatArMessage } from '../../../../shared/errors/error-messages.ar';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';
import { BusinessRuleError } from '../errors';
import { JournalEntriesService } from './journal-entries.service';
import {
  buildAmortisationLines,
  expectedAccountTypes,
  firstOfMonth,
  type AmortisationKind,
} from '../../domain/amortisation-schedule';
import {
  releaseAmortisationLine,
  runAmortisationReleases,
  type DueAmortisationLine,
} from './amortisation-release';

type ScheduleRow = Selectable<AmortisationSchedulesTable>;

interface LineRow {
  id: string;
  schedule_id: string;
  line_no: number;
  period_end: string | Date;
  amount: string;
  journal_entry_id: string | null;
  posted_at: Date | null;
  last_error: string | null;
  entry_number: string | null;
  entry_status: string | null;
}

/**
 * مصروفات مقدمة وإيرادات مؤجلة. A schedule spreads an amount already sitting
 * on a balance-sheet account over N months. Activating it does NOT post the
 * initial recognition (the purchase invoice / voucher / manual entry that
 * paid or billed it did); it only schedules the monthly releases. Each
 * due month posts one AUTO entry (source 'amortisation_schedule', source id
 * = the line id, dated the month end): prepaid → Dr expense / Cr prepaid
 * asset; deferred → Dr deferred revenue / Cr revenue. Due months run daily
 * (AmortisationSchedulerService) and on demand ("post due now").
 */
@Injectable()
export class AmortisationSchedulesService {
  private readonly logger = new Logger(AmortisationSchedulesService.name);

  constructor(
    private readonly journalEntries: JournalEntriesService,
    private readonly tenantSettings: TenantSettingsService,
  ) {}

  async list(db: Kysely<TenantDatabase>): Promise<AmortisationScheduleDto[]> {
    const rows = await db.selectFrom('amortisation_schedules').selectAll().orderBy('created_at', 'desc').execute();
    if (rows.length === 0) return [];
    const lines = await this.lineRows(db, rows.map((r) => r.id));
    return rows.map((row) => toDto(row, lines.filter((l) => l.schedule_id === row.id)));
  }

  async get(db: Kysely<TenantDatabase>, id: string, today = localIsoDate()): Promise<AmortisationScheduleDetailDto> {
    const row = await this.find(db, id);
    const lines = await this.lineRows(db, [id]);
    return { ...toDto(row, lines), lines: lines.map((l) => lineToDto(l, today)) };
  }

  /** Create, or edit a draft (its months are regenerated). */
  async save(db: Kysely<TenantDatabase>, id: string | null, input: SaveAmortisationScheduleDto): Promise<AmortisationScheduleDetailDto> {
    await this.validateAccounts(db, input.kind, input.balanceAccountId, input.pnlAccountId);
    const currency = (await this.tenantSettings.get(db)).currencyCode;
    const startMonth = firstOfMonth(input.startMonth);
    const plan = planLines(Money.fromMinorUnits(BigInt(input.totalMinorUnits), currency), startMonth, input.months);
    const values = {
      kind: input.kind,
      name: input.name,
      total_amount: input.totalMinorUnits,
      start_month: startMonth,
      months: input.months,
      balance_account_id: input.balanceAccountId,
      pnl_account_id: input.pnlAccountId,
      cost_center_id: input.costCenterId ?? null,
      branch_id: input.branchId ?? null,
      notes: input.notes ?? null,
    };
    const scheduleId = await withTransaction(db, async (trx) => {
      let targetId = id;
      if (targetId) {
        const existing = await trx.selectFrom('amortisation_schedules').selectAll().where('id', '=', targetId).forUpdate().executeTakeFirst();
        if (!existing) throw entityNotFound('AMORTISATION_SCHEDULE', targetId);
        assertDraft(existing);
        await trx.updateTable('amortisation_schedules').set({ ...values, updated_at: new Date() }).where('id', '=', targetId).execute();
        await trx.deleteFrom('amortisation_schedule_lines').where('schedule_id', '=', targetId).execute();
      } else {
        targetId = randomUUID();
        await trx.insertInto('amortisation_schedules').values({ id: targetId, ...values }).execute();
      }
      await trx
        .insertInto('amortisation_schedule_lines')
        .values(
          plan.map((line) => ({
            id: randomUUID(),
            schedule_id: targetId!,
            line_no: line.lineNo,
            period_end: line.periodEnd,
            amount: line.amount.toMinorUnits().toString(),
          })),
        )
        .execute();
      return targetId;
    });
    return this.get(db, scheduleId);
  }

  async activate(db: Kysely<TenantDatabase>, id: string): Promise<AmortisationScheduleDetailDto> {
    const row = await this.find(db, id);
    assertDraft(row);
    // Accounts may have changed since the draft was saved.
    await this.validateAccounts(db, row.kind as AmortisationKind, row.balance_account_id, row.pnl_account_id);
    await db
      .updateTable('amortisation_schedules')
      .set({ status: 'active', activated_at: new Date(), updated_at: new Date() })
      .where('id', '=', id)
      .where('status', '=', 'draft')
      .execute();
    return this.get(db, id);
  }

  /** Stops future releases; months already released stay in the books. */
  async cancel(db: Kysely<TenantDatabase>, id: string): Promise<AmortisationScheduleDetailDto> {
    const row = await this.find(db, id);
    if (row.status !== 'active') {
      throw new BusinessRuleError('Only an active schedule can be cancelled.', {
        code: 'AMORTISATION_SCHEDULE.NOT_ACTIVE',
        params: { name: row.name },
      });
    }
    await db
      .updateTable('amortisation_schedules')
      .set({ status: 'cancelled', cancelled_at: new Date(), updated_at: new Date() })
      .where('id', '=', id)
      .execute();
    return this.get(db, id);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const row = await this.find(db, id);
    assertDraft(row);
    await db.deleteFrom('amortisation_schedules').where('id', '=', id).execute();
  }

  /**
   * Posts every month of an active schedule whose month end is on or before
   * `today` and that has no entry yet. A month that cannot post (closed
   * period…) is recorded on its line and reported; the rest still post.
   */
  async postDue(db: Kysely<TenantDatabase>, today = localIsoDate(), scheduleId?: string): Promise<AmortisationRunResultDto> {
    let query = db
      .selectFrom('amortisation_schedule_lines as l')
      .innerJoin('amortisation_schedules as s', 's.id', 'l.schedule_id')
      .select([
        'l.id as line_id',
        'l.line_no',
        'l.period_end',
        'l.amount',
        's.id as schedule_id',
        's.name',
        's.kind',
        's.months',
        's.balance_account_id',
        's.pnl_account_id',
        's.cost_center_id',
        's.branch_id',
      ])
      .where('s.status', '=', 'active')
      .where('l.journal_entry_id', 'is', null)
      .where('l.period_end', '<=', today);
    if (scheduleId) query = query.where('s.id', '=', scheduleId);
    const rows = await query.orderBy('l.period_end').orderBy('s.name').orderBy('l.line_no').execute();
    const due: DueAmortisationLine[] = rows.map((r) => ({
      lineId: r.line_id,
      lineNo: r.line_no,
      periodEnd: toDate(r.period_end),
      amountMinorUnits: String(r.amount),
      scheduleId: r.schedule_id,
      scheduleName: r.name,
      kind: r.kind as AmortisationKind,
      months: r.months,
      balanceAccountId: r.balance_account_id,
      pnlAccountId: r.pnl_account_id,
      costCenterId: r.cost_center_id,
      branchId: r.branch_id,
    }));

    const { posted, failures } = await runAmortisationReleases(due, (line) =>
      withTransaction(db, (trx) =>
        releaseAmortisationLine(
          {
            lockLine: (lineId) =>
              trx
                .selectFrom('amortisation_schedule_lines')
                .select('journal_entry_id as journalEntryId')
                .where('id', '=', lineId)
                .forUpdate()
                .executeTakeFirst(),
            markReleased: async (lineId, journalEntryId) => {
              await trx
                .updateTable('amortisation_schedule_lines')
                .set({ journal_entry_id: journalEntryId, posted_at: new Date(), last_error: null, last_attempt_at: new Date() })
                .where('id', '=', lineId)
                .execute();
            },
          },
          { createAuto: (input) => this.journalEntries.createAuto(trx, input) },
          line,
        ),
      ),
    );

    const failed: AmortisationRunResultDto['failed'] = [];
    for (const { line, error } of failures) {
      const message = describeError(error);
      this.logger.warn(`Amortisation "${line.scheduleName}" ${line.periodEnd} could not post: ${error instanceof Error ? error.message : String(error)}`);
      await db
        .updateTable('amortisation_schedule_lines')
        .set({ last_error: message, last_attempt_at: new Date() })
        .where('id', '=', line.lineId)
        .execute();
      failed.push({ scheduleId: line.scheduleId, scheduleName: line.scheduleName, periodEnd: line.periodEnd, error: message });
    }

    await this.completeFinished(db, [...new Set(posted.map((l) => l.scheduleId))]);
    const total = posted.reduce((sum, line) => sum + BigInt(line.amountMinorUnits), 0n);
    return { posted: posted.length, totalMinorUnits: total.toString(), failed };
  }

  private async completeFinished(db: Kysely<TenantDatabase>, scheduleIds: string[]): Promise<void> {
    if (scheduleIds.length === 0) return;
    const open = await db
      .selectFrom('amortisation_schedule_lines')
      .select('schedule_id')
      .where('schedule_id', 'in', scheduleIds)
      .where('journal_entry_id', 'is', null)
      .groupBy('schedule_id')
      .execute();
    const stillOpen = new Set(open.map((r) => r.schedule_id));
    const done = scheduleIds.filter((id) => !stillOpen.has(id));
    if (done.length === 0) return;
    await db
      .updateTable('amortisation_schedules')
      .set({ status: 'completed', updated_at: new Date() })
      .where('id', 'in', done)
      .where('status', '=', 'active')
      .execute();
  }

  private async validateAccounts(db: Kysely<TenantDatabase>, kind: AmortisationKind, balanceId: string, pnlId: string): Promise<void> {
    if (balanceId === pnlId) {
      throw new BusinessRuleError('The balance-sheet and P&L accounts must differ.', { code: 'AMORTISATION_SCHEDULE.SAME_ACCOUNTS' });
    }
    const accounts = await db
      .selectFrom('chart_of_accounts')
      .select(['id', 'code', 'name', 'account_type', 'is_group', 'is_active'])
      .where('id', 'in', [balanceId, pnlId])
      .execute();
    const expected = expectedAccountTypes(kind);
    const check = (accountId: string, type: string, code: string) => {
      const account = accounts.find((a) => a.id === accountId);
      if (!account) throw entityNotFound('CHART_OF_ACCOUNT', accountId);
      if (account.account_type !== type || account.is_group || !account.is_active) {
        throw new BusinessRuleError(`Account "${account.code}" cannot be used here.`, {
          code,
          params: { account: `${account.code} ${account.name}` },
        });
      }
    };
    check(balanceId, expected.balance, kind === 'prepaid_expense' ? 'AMORTISATION_SCHEDULE.PREPAID_ACCOUNT_INVALID' : 'AMORTISATION_SCHEDULE.DEFERRED_ACCOUNT_INVALID');
    check(pnlId, expected.pnl, kind === 'prepaid_expense' ? 'AMORTISATION_SCHEDULE.EXPENSE_ACCOUNT_INVALID' : 'AMORTISATION_SCHEDULE.REVENUE_ACCOUNT_INVALID');
  }

  private async find(db: Kysely<TenantDatabase>, id: string): Promise<ScheduleRow> {
    const row = await db.selectFrom('amortisation_schedules').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('AMORTISATION_SCHEDULE', id);
    return row;
  }

  private async lineRows(db: Kysely<TenantDatabase>, scheduleIds: string[]): Promise<LineRow[]> {
    return db
      .selectFrom('amortisation_schedule_lines as l')
      .leftJoin('journal_entries as je', 'je.id', 'l.journal_entry_id')
      .select([
        'l.id',
        'l.schedule_id',
        'l.line_no',
        'l.period_end',
        'l.amount',
        'l.journal_entry_id',
        'l.posted_at',
        'l.last_error',
        'je.entry_number',
        'je.status as entry_status',
      ])
      .where('l.schedule_id', 'in', scheduleIds)
      .orderBy('l.line_no')
      .execute();
  }
}

function planLines(total: Money, startMonth: string, months: number) {
  if (total.toMinorUnits() < BigInt(months)) {
    throw new BusinessRuleError('The amount is too small to split over that many months.', {
      code: 'AMORTISATION_SCHEDULE.AMOUNT_TOO_SMALL',
      params: { months },
    });
  }
  return buildAmortisationLines(total, startMonth, months);
}

function assertDraft(row: ScheduleRow): void {
  if (row.status !== 'draft') {
    throw new BusinessRuleError('Only a draft schedule can be changed or deleted.', {
      code: 'AMORTISATION_SCHEDULE.NOT_DRAFT',
      params: { name: row.name },
    });
  }
}

function describeError(error: unknown): string {
  if (error instanceof DomainError) return formatArMessage(error.code, error.params);
  return error instanceof Error ? error.message : String(error);
}

function toDate(value: string | Date): string {
  return typeof value === 'string' ? value.slice(0, 10) : localIsoDate(value);
}

function lineStatus(line: LineRow, today: string): AmortisationLineDto['status'] {
  if (line.journal_entry_id) return line.entry_status === 'draft' ? 'in_review' : 'posted';
  if (line.last_error) return 'failed';
  return toDate(line.period_end) <= today ? 'due' : 'scheduled';
}

function lineToDto(line: LineRow, today: string): AmortisationLineDto {
  return {
    id: line.id,
    lineNo: line.line_no,
    periodEnd: toDate(line.period_end),
    amountMinorUnits: String(line.amount),
    status: lineStatus(line, today),
    journalEntryId: line.journal_entry_id,
    journalEntryNumber: line.entry_number,
    postedAt: line.posted_at ? new Date(line.posted_at).toISOString() : null,
    lastError: line.last_error,
  };
}

function toDto(row: ScheduleRow, lines: LineRow[]): AmortisationScheduleDto {
  let released = 0n;
  let releasedMonths = 0;
  let nextPeriodEnd: string | null = null;
  for (const line of lines) {
    if (line.journal_entry_id) {
      released += BigInt(line.amount);
      releasedMonths += 1;
    } else if (!nextPeriodEnd) {
      nextPeriodEnd = toDate(line.period_end);
    }
  }
  const total = BigInt(row.total_amount);
  return {
    id: row.id,
    kind: row.kind as AmortisationKind,
    name: row.name,
    totalMinorUnits: String(row.total_amount),
    startMonth: toDate(row.start_month),
    months: row.months,
    balanceAccountId: row.balance_account_id,
    pnlAccountId: row.pnl_account_id,
    costCenterId: row.cost_center_id,
    branchId: row.branch_id,
    status: row.status as AmortisationScheduleDto['status'],
    notes: row.notes,
    releasedMinorUnits: released.toString(),
    remainingMinorUnits: (total - released).toString(),
    releasedMonths,
    nextPeriodEnd: row.status === 'active' || row.status === 'draft' ? nextPeriodEnd : null,
  };
}
