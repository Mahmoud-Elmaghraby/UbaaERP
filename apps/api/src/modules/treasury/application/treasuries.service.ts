import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Kysely, Selectable } from 'kysely';
import type {
  CreateTreasuryDto,
  TreasuryDto,
  TreasuryKindDto,
  TreasuryLookupItemDto,
  UpdateTreasuryDto,
} from '@erp-platform/contracts';
import type { TenantDatabase, TreasuriesTable } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { OutboxWriterService } from '../../../shared/outbox/application/services/outbox-writer.service';
import { TreasuryMovementRegistry } from '../../../shared/treasury/treasury-movements';
import { BusinessRuleError, ConflictError, isPostgresUniqueViolation } from '../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../shared/errors/entity-errors';
import { localIsoDate } from '../../../shared/time/local-date';
import { mainBranchId } from '../../../shared/branches/branch-resolver';
import { FeatureAvailabilityService } from '../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { assertPostableAccountOfType } from '../../../shared/accounting-mappings/accounting-mapping-guard';
import { canUseTreasury, treasuryAccessOf } from '../../../shared/treasury/treasury-access';

export const TREASURY_OPENING_BALANCE_EVENT = 'treasury.treasury.opening_balance_set';

const money = (minor: bigint, currency: string) => ({ amountMinorUnits: minor.toString(), currency });

/**
 * Treasuries (cash boxes, banks, e-wallets): CRUD, the default per kind and
 * currency, and current balances (opening balance + every movement any
 * module reported through TreasuryMovementRegistry).
 *
 * The opening balance is a business fact of the treasury; when it changes,
 * an outbox event lets Accounting (if enabled) post the difference against
 * the opening-balance equity account — same rule as customer/supplier
 * opening balances.
 */
@Injectable()
export class TreasuriesService {
  constructor(
    private readonly movements: TreasuryMovementRegistry,
    private readonly outbox: OutboxWriterService,
    private readonly features: FeatureAvailabilityService,
  ) {}

  /** The treasuries (with balances) the user may use at all — a user limited to some treasuries sees only those (gap #104). */
  async list(db: Kysely<TenantDatabase>, userId: string | null = null): Promise<TreasuryDto[]> {
    const access = await treasuryAccessOf(db, userId);
    const [all, balances] = await Promise.all([
      db.selectFrom('treasuries').selectAll().orderBy('kind').orderBy('code').execute(),
      this.balances(db),
    ]);
    const rows = all.filter((row) => canUseTreasury(access, { id: row.id, branchId: row.branch_id }, 'any'));
    const custody = await this.custodyInfo(db, rows);
    return rows.map((row) => toDto(row, balances.get(row.id) ?? 0n, custody.get(row.id)));
  }

  /**
   * Active treasuries for the pickers, each with what the user may do with it (gap #104) and whether it
   * is their own default box (gap #101). Treasuries the user may not use stay in the list (so a document's
   * treasury name still shows) with both rights false; the pickers offer only the usable ones.
   */
  async lookup(db: Kysely<TenantDatabase>, userId: string | null = null): Promise<TreasuryLookupItemDto[]> {
    const access = await treasuryAccessOf(db, userId);
    const rows = await db
      .selectFrom('treasuries')
      .select(['id', 'code', 'name', 'kind', 'currency', 'is_default', 'branch_id'])
      .where('is_active', '=', true)
      .orderBy('is_default', 'desc')
      .orderBy('kind')
      .orderBy('code')
      .execute();
    return rows.map((r) => {
      const place = { id: r.id, branchId: r.branch_id };
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        kind: r.kind as TreasuryKindDto,
        currency: r.currency,
        isDefault: r.is_default,
        branchId: r.branch_id,
        canDeposit: canUseTreasury(access, place, 'deposit'),
        canWithdraw: canUseTreasury(access, place, 'withdraw'),
        isMyDefault: access.defaultTreasuryId === r.id,
      };
    });
  }

  /** A treasury the user may not use at all is not theirs to open (balance, statement) — gap #104. */
  async assertVisible(db: Kysely<TenantDatabase>, userId: string | null, id: string): Promise<void> {
    const row = await this.findRow(db, id);
    if (!canUseTreasury(await treasuryAccessOf(db, userId), { id: row.id, branchId: row.branch_id }, 'any')) {
      throw new BusinessRuleError(`You may not use treasury "${row.name}".`, { code: 'TREASURY.ACCESS_DENIED', params: { name: row.name } });
    }
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<TreasuryDto> {
    const row = await this.findRow(db, id);
    const balances = await this.balances(db, id);
    const custody = await this.custodyInfo(db, [row]);
    return toDto(row, balances.get(id) ?? 0n, custody.get(id));
  }

  async findRow(db: Kysely<TenantDatabase>, id: string): Promise<Selectable<TreasuriesTable>> {
    const row = await db.selectFrom('treasuries').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('TREASURY', id);
    return row;
  }

  /**
   * Movement totals (without opening balances) per treasury, up to `asOf` (default: everything). Without `asOf` the
   * sources sum in SQL (W10); a dated balance still reads the movements, whose dates come from each source.
   */
  async balances(db: Kysely<TenantDatabase>, treasuryId: string | null = null, asOf?: string): Promise<Map<string, bigint>> {
    if (!asOf) return this.movements.sums(db, treasuryId);
    const movements = await this.movements.list(db, treasuryId);
    const totals = new Map<string, bigint>();
    for (const m of movements) {
      if (asOf && m.date > asOf) continue;
      totals.set(m.treasuryId, (totals.get(m.treasuryId) ?? 0n) + m.amountMinor);
    }
    return totals;
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: CreateTreasuryDto,
    context: { schema: string; actorUserId: string | null },
  ): Promise<TreasuryDto> {
    const id = randomUUID();
    if (input.kind === 'custody') {
      await this.assertCustodyFields(db, input.employeeId ?? null, input.costCenterId ?? null);
      if (!input.chartOfAccountId && (await this.features.isEnabled(db, context.schema, FEATURE_KEYS.ACCOUNTING))) {
        input = { ...input, chartOfAccountId: await this.defaultCustodyAccount(db) };
      }
      await this.assertCustodyAccount(db, context.schema, input.chartOfAccountId ?? null);
    }
    try {
      await withTransaction(db, async (trx) => {
        const branchId = input.branchId ?? (await mainBranchId(trx));
        if (input.isDefault) await this.clearDefault(trx, input.kind, input.currency, branchId);
        await trx
          .insertInto('treasuries')
          .values({
            id,
            code: input.code,
            name: input.name,
            kind: input.kind,
            currency: input.currency,
            bank_name: input.bankName ?? null,
            account_number: input.accountNumber ?? null,
            iban: input.iban ?? null,
            chart_of_account_id: input.chartOfAccountId ?? null,
            branch_id: branchId,
            opening_balance_amount: input.openingBalanceMinorUnits ?? '0',
            opening_balance_date: input.openingBalanceDate ?? null,
            is_default: input.isDefault ?? false,
            notes: input.notes ?? null,
            ...(input.kind === 'custody'
              ? {
                  employee_id: input.employeeId ?? null,
                  custody_limit_amount: input.custodyLimitMinorUnits && input.custodyLimitMinorUnits !== '0' ? input.custodyLimitMinorUnits : null,
                  settlement_days: input.settlementDays ?? null,
                  allow_top_up: input.allowTopUp ?? false,
                  cost_center_id: input.costCenterId ?? null,
                }
              : {}),
          })
          .execute();
        await this.writeOpeningBalanceEvent(trx, context, id, input.name, {
          date: input.openingBalanceDate ?? localIsoDate(),
          previous: 0n,
          next: BigInt(input.openingBalanceMinorUnits ?? '0'),
          currency: input.currency,
        });
      });
    } catch (err) {
      throw this.translateUniqueViolation(err, input.code);
    }
    return this.getById(db, id);
  }

  async update(
    db: Kysely<TenantDatabase>,
    id: string,
    input: UpdateTreasuryDto,
    context: { schema: string; actorUserId: string | null },
  ): Promise<TreasuryDto> {
    try {
      await withTransaction(db, async (trx) => {
        const existing = await trx.selectFrom('treasuries').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
        if (!existing) throw entityNotFound('TREASURY', id);
        const custody = existing.kind === 'custody';
        if (custody && (input.employeeId !== undefined || input.costCenterId !== undefined)) {
          await this.assertCustodyFields(
            trx,
            input.employeeId !== undefined ? input.employeeId : existing.employee_id,
            input.costCenterId !== undefined ? input.costCenterId : existing.cost_center_id,
          );
        }
        if (custody && input.chartOfAccountId !== undefined) await this.assertCustodyAccount(trx, context.schema, input.chartOfAccountId);
        // One default per branch, kind and currency (gap #101): moving a default box to another branch
        // takes over that branch's default.
        const branchId = input.branchId ?? existing.branch_id;
        if (input.isDefault ?? (existing.is_default && branchId !== existing.branch_id)) {
          await this.clearDefault(trx, existing.kind, existing.currency, branchId, id);
        }
        await trx
          .updateTable('treasuries')
          .set({
            ...(input.code !== undefined ? { code: input.code } : {}),
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.bankName !== undefined ? { bank_name: input.bankName } : {}),
            ...(input.accountNumber !== undefined ? { account_number: input.accountNumber } : {}),
            ...(input.iban !== undefined ? { iban: input.iban } : {}),
            ...(input.chartOfAccountId !== undefined ? { chart_of_account_id: input.chartOfAccountId } : {}),
            ...(input.branchId !== undefined ? { branch_id: input.branchId } : {}),
            ...(input.openingBalanceMinorUnits !== undefined ? { opening_balance_amount: input.openingBalanceMinorUnits } : {}),
            ...(input.openingBalanceDate !== undefined ? { opening_balance_date: input.openingBalanceDate } : {}),
            ...(input.isDefault !== undefined ? { is_default: input.isDefault } : {}),
            ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
            ...(custody && input.employeeId !== undefined ? { employee_id: input.employeeId } : {}),
            ...(custody && input.custodyLimitMinorUnits !== undefined
              ? { custody_limit_amount: input.custodyLimitMinorUnits && input.custodyLimitMinorUnits !== '0' ? input.custodyLimitMinorUnits : null }
              : {}),
            ...(custody && input.settlementDays !== undefined ? { settlement_days: input.settlementDays } : {}),
            ...(custody && input.allowTopUp !== undefined ? { allow_top_up: input.allowTopUp } : {}),
            ...(custody && input.costCenterId !== undefined ? { cost_center_id: input.costCenterId } : {}),
            updated_at: new Date(),
          })
          .where('id', '=', id)
          .execute();
        if (input.openingBalanceMinorUnits !== undefined) {
          await this.writeOpeningBalanceEvent(trx, context, id, existing.name, {
            date: input.openingBalanceDate ?? existing.opening_balance_date ?? localIsoDate(),
            previous: BigInt(existing.opening_balance_amount),
            next: BigInt(input.openingBalanceMinorUnits),
            currency: existing.currency,
          });
        }
      });
    } catch (err) {
      throw this.translateUniqueViolation(err, input.code);
    }
    return this.getById(db, id);
  }

  /** Only a treasury nothing ever went through can be deleted; otherwise deactivate it. */
  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const row = await this.findRow(db, id);
    const movements = await this.movements.list(db, id);
    const referenced = await db
      .selectFrom('pos_sessions')
      .select('id')
      .where('treasury_id', '=', id)
      .unionAll(db.selectFrom('payments_received').select('id').where('treasury_id', '=', id))
      .unionAll(db.selectFrom('supplier_payments').select('id').where('treasury_id', '=', id))
      .unionAll(db.selectFrom('treasury_vouchers').select('id').where((eb) => eb.or([eb('treasury_id', '=', id), eb('to_treasury_id', '=', id)])))
      .limit(1)
      .execute();
    if (movements.length > 0 || referenced.length > 0) {
      throw new BusinessRuleError(`Treasury "${row.name}" has movements and cannot be deleted.`, {
        code: 'TREASURY.IN_USE',
        params: { name: row.name },
      });
    }
    await db.deleteFrom('treasuries').where('id', '=', id).execute();
  }

  /** A custody (عهدة, migration 0138) belongs to an existing employee; its cost centre must exist. */
  private async assertCustodyFields(db: Kysely<TenantDatabase>, employeeId: string | null, costCenterId: string | null): Promise<void> {
    if (!employeeId) {
      throw new BusinessRuleError('A custody needs the employee who holds it.', { code: 'TREASURY.CUSTODY_EMPLOYEE_REQUIRED' });
    }
    const employee = await db.selectFrom('employees').select('id').where('id', '=', employeeId).executeTakeFirst();
    if (!employee) throw entityNotFound('EMPLOYEE', employeeId);
    if (costCenterId) {
      const center = await db.selectFrom('cost_centers').select('id').where('id', '=', costCenterId).executeTakeFirst();
      if (!center) throw entityNotFound('COST_CENTER', costCenterId);
    }
  }

  /**
   * The account a new custody takes when none is chosen (also for a user who can't see the chart): the one the
   * existing custodies use, else the template's «عهد الموظفين» (1110, migration 0166); null if neither exists.
   */
  private async defaultCustodyAccount(db: Kysely<TenantDatabase>): Promise<string | null> {
    const used = await db
      .selectFrom('treasuries')
      .select('chart_of_account_id')
      .where('kind', '=', 'custody')
      .where('chart_of_account_id', 'is not', null)
      .groupBy('chart_of_account_id')
      .orderBy((eb) => eb.fn.countAll(), 'desc')
      .executeTakeFirst();
    if (used?.chart_of_account_id) return used.chart_of_account_id;
    const template = await db
      .selectFrom('chart_of_accounts')
      .select('id')
      .where('code', '=', '1110')
      .where('is_group', '=', false)
      .where('is_active', '=', true)
      .executeTakeFirst();
    return template?.id ?? null;
  }

  /**
   * With Accounting on, a custody posts to its own asset account (e.g. "عهد الموظفين" — several
   * custodies may share it): falling back to the cash mapping would hide the money the employee holds.
   */
  private async assertCustodyAccount(db: Kysely<TenantDatabase>, schema: string, accountId: string | null): Promise<void> {
    if (!(await this.features.isEnabled(db, schema, FEATURE_KEYS.ACCOUNTING))) return;
    if (!accountId) {
      throw new BusinessRuleError('A custody needs its chart account while Accounting is on.', { code: 'TREASURY.CUSTODY_ACCOUNT_REQUIRED' });
    }
    await assertPostableAccountOfType(db, accountId, ['asset'], 'حساب العهدة');
    // A dedicated account: not a mapping that has its own sub-ledger (e.g. employee advances —
    // custody money there would break that reconciliation) and not a cash / bank treasury's.
    const settings = await db.selectFrom('accounting_settings').selectAll().executeTakeFirst();
    const mapped = Object.entries(settings ?? {}).some(([key, value]) => key.endsWith('_account_id') && value === accountId);
    const cashBox = await db
      .selectFrom('treasuries')
      .select('id')
      .where('chart_of_account_id', '=', accountId)
      .where('kind', '<>', 'custody')
      .executeTakeFirst();
    if (mapped || cashBox) {
      throw new BusinessRuleError('A custody needs its own account, not one used by a mapping or another treasury.', {
        code: 'TREASURY.CUSTODY_ACCOUNT_SHARED',
      });
    }
  }

  /**
   * Custody status per custody treasury: the employee's name, since when the money now held has
   * been out (the funding that took the balance above zero) and whether that passed settlement_days.
   */
  private async custodyInfo(db: Kysely<TenantDatabase>, rows: Selectable<TreasuriesTable>[]): Promise<Map<string, CustodyInfo>> {
    const out = new Map<string, CustodyInfo>();
    const custodies = rows.filter((r) => r.kind === 'custody');
    if (custodies.length === 0) return out;
    const employeeIds = [...new Set(custodies.map((r) => r.employee_id).filter((v): v is string => Boolean(v)))];
    const employees = employeeIds.length
      ? await db.selectFrom('employees').select(['id', 'full_name']).where('id', 'in', employeeIds).execute()
      : [];
    const names = new Map(employees.map((e) => [e.id, e.full_name]));
    const today = localIsoDate();
    for (const row of custodies) {
      const movements = (await this.movements.list(db, row.id)).sort((a, b) =>
        a.date === b.date ? a.sequence.localeCompare(b.sequence) : a.date < b.date ? -1 : 1,
      );
      let balance = BigInt(row.opening_balance_amount);
      let since: string | null = balance > 0n ? (row.opening_balance_date ?? null) : null;
      for (const m of movements) {
        const before = balance;
        balance += m.amountMinor;
        if (balance <= 0n) since = null;
        else if (before <= 0n) since = m.date;
      }
      const overdue = since !== null && row.settlement_days !== null && addDays(since, row.settlement_days) < today;
      out.set(row.id, { employeeName: row.employee_id ? (names.get(row.employee_id) ?? null) : null, since, overdue });
    }
    return out;
  }

  private async clearDefault(db: Kysely<TenantDatabase>, kind: string, currency: string, branchId: string, exceptId?: string): Promise<void> {
    let q = db
      .updateTable('treasuries')
      .set({ is_default: false, updated_at: new Date() })
      .where('kind', '=', kind)
      .where('currency', '=', currency)
      .where('branch_id', '=', branchId)
      .where('is_default', '=', true);
    if (exceptId) q = q.where('id', '!=', exceptId);
    await q.execute();
  }

  private async writeOpeningBalanceEvent(
    trx: Kysely<TenantDatabase>,
    context: { schema: string; actorUserId: string | null },
    treasuryId: string,
    name: string,
    change: { date: string; previous: bigint; next: bigint; currency: string },
  ): Promise<void> {
    if (change.previous === change.next) return;
    await this.outbox.write(trx, TREASURY_OPENING_BALANCE_EVENT, {
      schema: context.schema,
      entityType: 'treasury',
      entityId: treasuryId,
      action: 'opening_balance_set',
      actorUserId: context.actorUserId,
      occurredAt: new Date(),
      metadata: {
        changeId: randomUUID(),
        treasuryName: name,
        date: change.date,
        previous: money(change.previous, change.currency),
        next: money(change.next, change.currency),
      },
    });
  }

  private translateUniqueViolation(err: unknown, code: string | undefined): unknown {
    if (!isPostgresUniqueViolation(err)) return err;
    const constraint = (err as { constraint?: string }).constraint ?? '';
    if (constraint.includes('chart_of_account')) {
      return new ConflictError('That chart account is already linked to another treasury.', {
        code: 'TREASURY.CHART_ACCOUNT_ALREADY_LINKED',
      });
    }
    return duplicateEntity('TREASURY', 'code', code);
  }
}

interface CustodyInfo {
  employeeName: string | null;
  since: string | null;
  overdue: boolean;
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function toDto(row: Selectable<TreasuriesTable>, movementsMinor: bigint, custody?: CustodyInfo): TreasuryDto {
  const opening = BigInt(row.opening_balance_amount);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind as TreasuryKindDto,
    currency: row.currency,
    bankName: row.bank_name,
    accountNumber: row.account_number,
    iban: row.iban,
    chartOfAccountId: row.chart_of_account_id,
    branchId: row.branch_id,
    openingBalance: money(opening, row.currency),
    openingBalanceDate: row.opening_balance_date,
    isActive: row.is_active,
    isDefault: row.is_default,
    notes: row.notes,
    balance: money(opening + movementsMinor, row.currency),
    employeeId: row.employee_id,
    employeeName: custody?.employeeName ?? null,
    custodyLimitMinorUnits: row.custody_limit_amount,
    settlementDays: row.settlement_days,
    allowTopUp: row.allow_top_up,
    costCenterId: row.cost_center_id,
    custodyOverdue: custody?.overdue ?? false,
    custodySince: custody?.since ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
