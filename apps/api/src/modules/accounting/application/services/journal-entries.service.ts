import { AccountingSettingsService } from './accounting-settings.service';
import { localIsoDate } from '../../../../shared/time/local-date';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { JOURNAL_ENTRY_REPOSITORY, type JournalEntryRepository } from '../ports/journal-entry.repository';
import {
  JOURNAL_ENTRY_LINE_REPOSITORY,
  type JournalEntryLineRepository,
} from '../ports/journal-entry-line.repository';
import type {
  JournalEntry,
  JournalEntryWithLines,
  JournalEntryFilters,
  JournalEntryPage,
  JournalEntryPageRequest,
  CreateJournalEntryInput,
  UpdateJournalEntryInput,
  CreateJournalEntryLineInput,
  JournalEntryLineToPersist,
  CreateAutoJournalEntryInput,
  JournalLineParties,
} from '../../domain/journal-entry.entity';
import { BusinessRuleError, isPostgresUniqueViolation } from '../errors';
import { DomainError } from '../../../../shared/errors/domain-errors';
import { mainBranchId } from '../../../../shared/branches/branch-resolver';
import { applyLineRules, loadLineRules, type LineRule } from './journal-line-rules';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { ChartOfAccountsService } from './chart-of-accounts.service';
import { AccountingPeriodsService } from './accounting-periods.service';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';

/**
 * Journal Entries (CLAUDE.md §10 — step 5, Accounting, Stage 2). Manual
 * entries only — no @OnEvent listeners yet (Stage 3, not built).
 *
 * Two-step by design, like every other document in this codebase:
 * create() persists a 'draft' and fully validates it (balance, postable
 * accounts), but has no effect on any account's balance yet. post() is
 * the one-way door that actually makes it count — see post()'s own
 * comment for why it re-validates the period, not just the balance.
 */
/** One id's outcome in bulkPost(): the posted entry, or the domain error that stopped it. */
export type BulkPostOutcome =
  | { id: string; ok: true; entry: JournalEntryWithLines }
  | { id: string; ok: false; entryNumber: string | null; error: DomainError | null };

@Injectable()
export class JournalEntriesService {
  private readonly logger = new Logger(JournalEntriesService.name);

  constructor(
    @Inject(JOURNAL_ENTRY_REPOSITORY) private readonly entries: JournalEntryRepository,
    @Inject(JOURNAL_ENTRY_LINE_REPOSITORY) private readonly lines: JournalEntryLineRepository,
    private readonly chartOfAccounts: ChartOfAccountsService,
    private readonly periods: AccountingPeriodsService,
    private readonly numberingSequences: NumberingSequencesService,
    private readonly tenantSettings: TenantSettingsService,
    // Optional so unit tests that build the service by hand keep working; Nest always provides it.
    @Optional() private readonly accountingSettings?: AccountingSettingsService,
  ) {}

  /**
   * Whether posting this entry needs 'accounting.approve': a manual entry
   * when Accounting Settings require approval, an automatic one when
   * automatic entries go through review.
   */
  async needsApproval(db: Kysely<TenantDatabase>, entry: Pick<JournalEntry, 'source'>): Promise<boolean> {
    if (!this.accountingSettings) return false;
    const settings = await this.accountingSettings.get(db);
    return entry.source === 'auto' ? settings.reviewAutoEntries : settings.requireEntryApproval;
  }

  list(db: Kysely<TenantDatabase>, filters?: JournalEntryFilters): Promise<JournalEntry[]> {
    return this.entries.list(db, filters);
  }

  /** One page of the list, newest first, with the total count (GET /journal-entries?limit=…). */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: JournalEntryFilters,
    page: JournalEntryPageRequest,
  ): Promise<JournalEntryPage> {
    if (
      filters.minAmountMinorUnits !== undefined &&
      filters.maxAmountMinorUnits !== undefined &&
      filters.minAmountMinorUnits > filters.maxAmountMinorUnits
    ) {
      return Promise.resolve({ items: [], total: 0, limit: page.limit, offset: page.offset });
    }
    return this.entries.listPage(db, filters, page);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<JournalEntryWithLines> {
    const entry = await this.entries.findById(db, id);
    if (!entry) throw entityNotFound('JOURNAL_ENTRY', id);
    const lines = await this.lines.listByJournalEntryId(db, id);
    return { ...entry, lines };
  }

  /**
   * Converts + validates raw lines from a controller into what the
   * repository will actually persist: exactly one non-zero side per
   * line, every account a postable leaf, and the whole set balancing
   * (total debits === total credits) in the given currency.
   */
  private async buildAndValidateLines(
    db: Kysely<TenantDatabase>,
    currency: string,
    rawLines: CreateJournalEntryLineInput[],
    manual = false,
  ): Promise<JournalEntryLineToPersist[]> {
    if (rawLines.length < 2) {
      throw new BusinessRuleError('A journal entry needs at least two lines to balance.', {
        code: 'JOURNAL_ENTRY.AT_LEAST_TWO_LINES_REQUIRED',
      });
    }

    const built: JournalEntryLineToPersist[] = [];
    let totalDebit = Money.zero(currency);
    let totalCredit = Money.zero(currency);

    for (const raw of rawLines) {
      const debit = Money.fromMinorUnits(BigInt(raw.debitAmountMinorUnits), currency);
      const credit = Money.fromMinorUnits(BigInt(raw.creditAmountMinorUnits), currency);
      if (debit.isPositive() === credit.isPositive()) {
        throw new BusinessRuleError(
          'Each journal entry line must have exactly one of a debit or a credit amount — not both, not neither.',
          { code: 'JOURNAL_ENTRY.LINE_MUST_HAVE_ONE_SIDE' },
        );
      }

      await this.chartOfAccounts.assertPostable(db, raw.accountId);

      built.push({
        accountId: raw.accountId,
        debitAmount: debit,
        creditAmount: credit,
        description: raw.description ?? null,
        costCenterId: raw.costCenterId ?? null,
        branchId: raw.branchId ?? null,
      });
      totalDebit = totalDebit.add(debit);
      totalCredit = totalCredit.add(credit);
    }

    if (!totalDebit.equals(totalCredit)) {
      throw new BusinessRuleError(
        `This entry does not balance — total debits ${totalDebit.toDecimalString()} ${currency}, ` +
          `total credits ${totalCredit.toDecimalString()} ${currency}.`,
        {
          code: 'JOURNAL_ENTRY.NOT_BALANCED',
          params: { totalDebit: totalDebit.toDecimalString(), totalCredit: totalCredit.toDecimalString(), currency },
        },
      );
    }

    // A hand-made line on a customers / suppliers / employee / treasury account names who or where.
    if (manual) {
      const parties = await this.validateManualLines(db, rawLines, currency);
      if (parties) built.forEach((line, index) => (line.parties = parties[index]));
    } else {
      // An automatic line keeps the party its listener named (migration 0161: a fleet station bill's payables
      // line names the station, so the supplier's statement and balance include it). Before, these were dropped.
      rawLines.forEach((raw, index) => {
        if (raw.customerId || raw.supplierId || raw.employeeId || raw.treasuryId) {
          built[index]!.parties = {
            customerId: raw.customerId ?? null,
            supplierId: raw.supplierId ?? null,
            employeeId: raw.employeeId ?? null,
            treasuryId: raw.treasuryId ?? null,
          };
        }
      });
    }

    return built;
  }

  /** Line rules (journal-line-rules.ts) for the editor; empty when Accounting Settings aren't wired (unit tests). */
  async lineRules(db: Kysely<TenantDatabase>): Promise<Map<string, LineRule>> {
    if (!this.accountingSettings) return new Map();
    return loadLineRules(db, await this.accountingSettings.get(db));
  }

  /**
   * Checks manual lines against the line rules (recurring templates too) and returns each line's
   * cleaned parties; null when there are no rules to apply.
   */
  async validateManualLines(
    db: Kysely<TenantDatabase>,
    lines: CreateJournalEntryLineInput[],
    currency?: string,
  ): Promise<JournalLineParties[] | null> {
    const rules = await this.lineRules(db);
    if (rules.size === 0) return null;
    const companyCurrency = currency ?? (await this.tenantSettings.get(db)).currencyCode;
    return applyLineRules(db, rules, lines, companyCurrency);
  }

  async create(db: Kysely<TenantDatabase>, input: CreateJournalEntryInput): Promise<JournalEntryWithLines> {
    const tenantSettings = await this.tenantSettings.get(db);
    const currency = tenantSettings.currencyCode;
    const builtLines = await this.buildAndValidateLines(db, currency, input.lines, true);

    return withTransaction(db, async (trx) => {
      const allocated = await this.numberingSequences.allocateNext(trx, 'journal_entry', null);
      const entry = await this.entries.create(trx, {
        entryNumber: allocated.formatted,
        entryDate: input.entryDate,
        currency,
        source: 'manual',
        description: input.description ?? null,
        notes: input.notes ?? null,
        customFields: input.customFields ?? {},
        branchId: input.branchId ?? null,
      });
      const lines = await this.lines.createMany(trx, entry.id, builtLines);
      return { ...entry, lines };
    });
  }

  async update(
    db: Kysely<TenantDatabase>,
    id: string,
    input: UpdateJournalEntryInput,
  ): Promise<JournalEntryWithLines> {
    const existing = await this.entries.findById(db, id);
    if (!existing) throw entityNotFound('JOURNAL_ENTRY', id);
    assertManual(existing);
    if (existing.status !== 'draft') {
      throw new BusinessRuleError(
        `Journal entry "${existing.entryNumber}" is "${existing.status}" and can no longer be edited.`,
        { code: 'JOURNAL_ENTRY.NOT_EDITABLE', params: { entryNumber: existing.entryNumber, status: existing.status } },
      );
    }

    const builtLines = await this.buildAndValidateLines(db, existing.currency, input.lines, true);

    return withTransaction(db, async (trx) => {
      const updated = await this.entries.update(trx, id, {
        entryDate: input.entryDate,
        description: input.description ?? null,
        notes: input.notes ?? null,
        customFields: input.customFields ?? {},
      });
      if (!updated) throw entityNotFound('JOURNAL_ENTRY', id);
      await this.lines.deleteByJournalEntryId(trx, id);
      const lines = await this.lines.createMany(trx, id, builtLines);
      return { ...updated, lines };
    });
  }

  /**
   * The one-way door. Re-validates the balance one more time (defense in
   * depth — cheap given the lines are already loaded) and, unlike
   * create()/update(), requires the entry's own accounting period to be
   * open — a draft can be written for any date, but actually posting is
   * what CLAUDE.md's period-close semantics are meant to block.
   */
  async post(
    db: Kysely<TenantDatabase>,
    id: string,
    options: { allowClosedPeriod?: boolean; canApprove?: boolean } = {},
  ): Promise<JournalEntryWithLines> {
    const entry = await this.getById(db, id);
    if (entry.status !== 'draft') {
      throw new BusinessRuleError(
        `Journal entry "${entry.entryNumber}" is "${entry.status}" — only a draft can be posted.`,
        { code: 'JOURNAL_ENTRY.NOT_POSTABLE', params: { entryNumber: entry.entryNumber, status: entry.status } },
      );
    }

    let totalDebit = Money.zero(entry.currency);
    let totalCredit = Money.zero(entry.currency);
    for (const line of entry.lines) {
      totalDebit = totalDebit.add(line.debitAmount);
      totalCredit = totalCredit.add(line.creditAmount);
    }
    if (!totalDebit.equals(totalCredit)) {
      throw new BusinessRuleError(`Journal entry "${entry.entryNumber}" does not balance and cannot be posted.`, {
        code: 'JOURNAL_ENTRY.POST_NOT_BALANCED',
        params: { entryNumber: entry.entryNumber },
      });
    }

    // A person posting (canApprove given) must hold 'accounting.approve' when approval applies.
    if (options.canApprove === false && (await this.needsApproval(db, entry))) {
      throw new BusinessRuleError(`Journal entry "${entry.entryNumber}" needs approval by an authorised accountant.`, {
        code: 'JOURNAL_ENTRY.APPROVAL_REQUIRED',
        params: { entryNumber: entry.entryNumber },
      });
    }
    if (!options.allowClosedPeriod) await this.periods.assertOpenForDate(db, entry.entryDate);
    // A draft written before the line rules (or before an account mapping changed) is checked again.
    // A reversal mirrors an entry already posted, so it is let through as it is.
    if (entry.source === 'manual' && !entry.reversalOfEntryId) {
      await this.validateManualLines(
        db,
        entry.lines.map((line) => ({
          accountId: line.accountId,
          debitAmountMinorUnits: line.debitAmount.toMinorUnits().toString(),
          creditAmountMinorUnits: line.creditAmount.toMinorUnits().toString(),
          ...line.parties,
        })),
        entry.currency,
      );
    }

    // Only while still a draft: a concurrent post/cancel/edit must not slip through.
    const updated = await this.entries.updateStatus(db, id, 'posted', new Date(), 'draft');
    if (!updated) {
      throw new BusinessRuleError(`Journal entry "${entry.entryNumber}" changed meanwhile — reload and try again.`, {
        code: 'JOURNAL_ENTRY.NOT_POSTABLE',
        params: { entryNumber: entry.entryNumber, status: 'changed' },
      });
    }
    return { ...updated, lines: entry.lines };
  }

  /**
   * Posts several drafts one by one with exactly post()'s checks (approval, open period, balance,
   * line rules). Each entry stands alone: one failing doesn't stop or undo the others, and every
   * id gets its own outcome. A branch-limited user (allowedBranchIds) can only post their
   * branches' entries — the others come back as BRANCH.ACCESS_DENIED.
   */
  async bulkPost(
    db: Kysely<TenantDatabase>,
    ids: readonly string[],
    options: { canApprove: boolean; allowedBranchIds?: string[] | null },
  ): Promise<BulkPostOutcome[]> {
    const allowed = options.allowedBranchIds && options.allowedBranchIds.length > 0 ? options.allowedBranchIds : null;
    const mainBranch = allowed ? await mainBranchId(db) : null;
    const outcomes: BulkPostOutcome[] = [];
    for (const id of new Set(ids)) {
      const entry = await this.entries.findById(db, id);
      if (!entry) {
        outcomes.push({ id, ok: false, entryNumber: null, error: entityNotFound('JOURNAL_ENTRY', id) });
        continue;
      }
      if (allowed && !allowed.includes(entry.branchId ?? mainBranch ?? '')) {
        outcomes.push({
          id,
          ok: false,
          entryNumber: entry.entryNumber,
          error: new BusinessRuleError(`Journal entry "${entry.entryNumber}" belongs to another branch.`, {
            code: 'BRANCH.ACCESS_DENIED',
          }),
        });
        continue;
      }
      try {
        const posted = await this.post(db, id, { canApprove: options.canApprove });
        outcomes.push({ id, ok: true, entry: posted });
      } catch (err) {
        if (err instanceof DomainError) {
          outcomes.push({ id, ok: false, entryNumber: entry.entryNumber, error: err });
        } else {
          // Not a business rule (e.g. a lost connection): reported for this id, the rest still run.
          this.logger.error(`Bulk post of journal entry ${id} failed`, err instanceof Error ? err.stack : String(err));
          outcomes.push({ id, ok: false, entryNumber: entry.entryNumber, error: null });
        }
      }
    }
    return outcomes;
  }

  async cancel(db: Kysely<TenantDatabase>, id: string): Promise<JournalEntry> {
    const entry = await this.entries.findById(db, id);
    if (!entry) throw entityNotFound('JOURNAL_ENTRY', id);
    assertManual(entry);
    if (entry.status !== 'draft') {
      throw new BusinessRuleError(
        `Journal entry "${entry.entryNumber}" is "${entry.status}" — only a draft can be cancelled. ` +
          'A posted entry is a ledger-worthy fact; reverse it instead.',
        { code: 'JOURNAL_ENTRY.NOT_CANCELLABLE', params: { entryNumber: entry.entryNumber, status: entry.status } },
      );
    }
    const updated = await this.entries.updateStatus(db, id, 'cancelled', undefined, 'draft');
    if (!updated) {
      throw new BusinessRuleError(`Journal entry "${entry.entryNumber}" changed meanwhile — reload and try again.`, {
        code: 'JOURNAL_ENTRY.NOT_CANCELLABLE',
        params: { entryNumber: entry.entryNumber, status: 'changed' },
      });
    }
    return updated;
  }

  /**
   * The real accounting reversal — creates a NEW draft entry with every
   * line's debit/credit swapped, linked back via reversalOfEntryId,
   * rather than voiding or deleting the posted original (preserves the
   * audit trail; see migration 0050's own reasoning). The caller still
   * has to post() the returned entry themselves, same discipline as
   * every other financial document in this codebase.
   */
  async reverse(
    db: Kysely<TenantDatabase>,
    id: string,
    options?: { reversalDate?: string; description?: string | null },
  ): Promise<JournalEntryWithLines> {
    const original = await this.getById(db, id);
    // An automatic entry mirrors its document: reversing it by hand would leave the document
    // out of the ledger. The document's own cancel / return / credit note undoes it.
    assertManual(original);
    if (original.status !== 'posted') {
      throw new BusinessRuleError(
        `Journal entry "${original.entryNumber}" is "${original.status}" — only a posted entry can be reversed.`,
        {
          code: 'JOURNAL_ENTRY.NOT_REVERSIBLE',
          params: { entryNumber: original.entryNumber, status: original.status },
        },
      );
    }

    const existingReversal = await this.entries.findActiveReversalOf(db, original.id);
    if (existingReversal) {
      throw new BusinessRuleError(
        `Journal entry "${original.entryNumber}" is already reversed by "${existingReversal.entryNumber}".`,
        {
          code: 'JOURNAL_ENTRY.ALREADY_REVERSED',
          params: { entryNumber: original.entryNumber, reversalNumber: existingReversal.entryNumber },
        },
      );
    }

    const reversalDate = options?.reversalDate ?? localIsoDate();
    const description = options?.description ?? `Reversal of ${original.entryNumber}`;

    const swappedLines: JournalEntryLineToPersist[] = original.lines.map((line) => ({
      accountId: line.accountId,
      debitAmount: line.creditAmount,
      creditAmount: line.debitAmount,
      description: line.description,
      // Carried through unchanged (Stage 4) — a reversal is reversing this
      // same line's activity, so it belongs to the same cost center, if any.
      costCenterId: line.costCenterId,
      branchId: line.branchId,
      // The reversal undoes the same party's / treasury's line.
      parties: line.parties,
    }));

    return withTransaction(db, async (trx) => {
      const allocated = await this.numberingSequences.allocateNext(trx, 'journal_entry', null);
      const entry = await this.entries.create(trx, {
        entryNumber: allocated.formatted,
        entryDate: reversalDate,
        currency: original.currency,
        source: 'manual',
        description,
        reversalOfEntryId: original.id,
        notes: null,
        customFields: {},
        branchId: original.branchId,
      });
      const lines = await this.lines.createMany(trx, entry.id, swappedLines);
      return { ...entry, lines };
    });
  }

  /**
   * Removes the automatic entry a source made (posted or not) — only for a
   * source that is itself being undone by the system, e.g. reopening a
   * fiscal year drops its closing entry. Never exposed to users.
   */
  async removeAutoEntry(db: Kysely<TenantDatabase>, sourceReferenceType: string, sourceReferenceId: string): Promise<void> {
    const existing = await this.entries.findBySourceReference(db, sourceReferenceType, sourceReferenceId);
    if (existing && existing.source === 'auto') await this.entries.delete(db, existing.id);
  }

  /**
   * Voiding a document (migration 0141): mirrors every automatic entry it made — those of
   * `sourceReferenceTypes`, or starting with one of them followed by ':' (e.g. 'payment_fx:<id>') —
   * dated `entryDate`, each keyed '<type>:void' on the same document so a retry never doubles it.
   * A draft original still waiting for approval is removed instead (it never reached the books).
   * Returns how many entries the document had; 0 means its posting hasn't run yet.
   */
  async reverseAutoEntriesOf(
    db: Kysely<TenantDatabase>,
    sourceReferenceId: string,
    options: { sourceReferenceTypes: string[]; entryDate: string; description: string },
  ): Promise<number> {
    const matches = (type: string | null): boolean =>
      !!type && !type.endsWith(':void') && options.sourceReferenceTypes.some((t) => type === t || type.startsWith(`${t}:`));
    const originals = (await this.entries.listBySourceReferenceId(db, sourceReferenceId)).filter(
      (e) => e.source === 'auto' && matches(e.sourceReferenceType),
    );
    for (const original of originals) {
      const voidType = `${original.sourceReferenceType}:void`;
      if (original.status === 'draft') {
        await this.entries.delete(db, original.id);
        continue;
      }
      if (original.status !== 'posted') continue;
      const lines = await this.lines.listByJournalEntryId(db, original.id);
      await this.createAuto(db, {
        entryDate: options.entryDate,
        description: options.description,
        branchId: original.branchId,
        reversalOfEntryId: original.id,
        sourceReferenceType: voidType,
        sourceReferenceId,
        lines: lines.map((line) => ({
          accountId: line.accountId,
          debitAmountMinorUnits: line.creditAmount.toMinorUnits().toString(),
          creditAmountMinorUnits: line.debitAmount.toMinorUnits().toString(),
          description: line.description,
          costCenterId: line.costCenterId,
          branchId: line.branchId,
          // The mirror undoes the same party's line (a supplier's statement is reversed with it).
          customerId: line.parties?.customerId ?? null,
          supplierId: line.parties?.supplierId ?? null,
          employeeId: line.parties?.employeeId ?? null,
          treasuryId: line.parties?.treasuryId ?? null,
        })),
      });
    }
    return originals.length;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const entry = await this.entries.findById(db, id);
    if (!entry) throw entityNotFound('JOURNAL_ENTRY', id);
    assertManual(entry);
    if (entry.status !== 'draft') {
      throw new BusinessRuleError(`Journal entry "${entry.entryNumber}" is "${entry.status}" and cannot be deleted.`, {
        code: 'JOURNAL_ENTRY.NOT_DELETABLE',
        params: { entryNumber: entry.entryNumber, status: entry.status },
      });
    }
    const deleted = await this.entries.delete(db, id);
    if (!deleted) throw entityNotFound('JOURNAL_ENTRY', id);
  }

  /**
   * Stage 6/7 auto-posting entry point — used only by Accounting's own
   * @OnEvent listeners (never the controller). Idempotent: an
   * @OnEvent listener invoked via the Outbox dispatcher can legitimately
   * fire more than once for the same underlying fact (a retry after a
   * transient failure), so this always checks
   * findBySourceReference() first. Three outcomes if a prior attempt
   * already ran:
   *  - already posted → return it as-is, nothing to do.
   *  - still a draft (post() failed last time, e.g. period not open
   *    yet) → try to post() it now, without creating a second entry.
   *  - anything else (cancelled — should not normally happen for an
   *    auto entry) → surface a clear error rather than silently
   *    inventing new behavior.
   * On genuinely first creation, builds + validates the lines, creates
   * a draft tagged source='auto' with the given source reference, then
   * immediately posts it — CLAUDE.md §9.2's "for review" staging option
   * is not built yet (no tenant setting exists to gate this), so an
   * auto-generated entry always posts immediately for now; see
   * claude/accounting-module-status.md.
   *
   * Errors are deliberately left to propagate (no try/catch here) —
   * the caller is an @OnEvent handler reacting to an Outbox-dispatched
   * event, and letting the throw surface is what makes
   * OutboxDispatcherService retry it instead of silently losing it.
   */
  async createAuto(db: Kysely<TenantDatabase>, input: CreateAutoJournalEntryInput): Promise<JournalEntryWithLines> {
    const existing = await this.entries.findBySourceReference(
      db,
      input.sourceReferenceType,
      input.sourceReferenceId,
    );
    if (existing) {
      if (existing.status === 'posted') {
        const lines = await this.lines.listByJournalEntryId(db, existing.id);
        return { ...existing, lines };
      }
      if (existing.status === 'draft') {
        if (!input.allowClosedPeriod && (await this.needsApproval(db, existing))) {
          return { ...existing, lines: await this.lines.listByJournalEntryId(db, existing.id) };
        }
        return this.post(db, existing.id, { allowClosedPeriod: input.allowClosedPeriod });
      }
      throw new BusinessRuleError(
        `Journal entry "${existing.entryNumber}" (auto-generated for ${input.sourceReferenceType} ` +
          `"${input.sourceReferenceId}") is "${existing.status}" — cannot be auto-posted again.`,
        {
          code: 'JOURNAL_ENTRY.AUTO_ALREADY_PROCESSED',
          params: {
            entryNumber: existing.entryNumber,
            sourceReferenceType: input.sourceReferenceType,
            sourceReferenceId: input.sourceReferenceId,
            status: existing.status,
          },
        },
      );
    }

    const tenantSettings = await this.tenantSettings.get(db);
    const currency = tenantSettings.currencyCode;
    const builtLines = await this.buildAndValidateLines(db, currency, input.lines);

    let created: JournalEntryWithLines;
    try {
      created = await withTransaction(db, async (trx) => {
        const allocated = await this.numberingSequences.allocateNext(trx, 'journal_entry', null);
        const entry = await this.entries.create(trx, {
          entryNumber: allocated.formatted,
          entryDate: input.entryDate,
          currency,
          source: 'auto',
          description: input.description ?? null,
          notes: null,
          customFields: {},
          sourceReferenceType: input.sourceReferenceType,
          sourceReferenceId: input.sourceReferenceId,
          branchId: input.branchId ?? null,
          reversalOfEntryId: input.reversalOfEntryId ?? null,
        });
        const lines = await this.lines.createMany(trx, entry.id, builtLines);
        return { ...entry, lines };
      });
    } catch (err) {
      // A genuine race with another attempt for the same source
      // reference (the findBySourceReference check above and this
      // INSERT are not atomic together) — the partial unique index from
      // migration 0051 is the real guarantee. Re-read and proceed the
      // same way the "already existed" branch above would have.
      if (!isPostgresUniqueViolation(err)) throw err;
      const raced = await this.entries.findBySourceReference(
        db,
        input.sourceReferenceType,
        input.sourceReferenceId,
      );
      if (!raced) throw err;
      if (raced.status === 'posted') {
        const lines = await this.lines.listByJournalEntryId(db, raced.id);
        return { ...raced, lines };
      }
      return this.post(db, raced.id, { allowClosedPeriod: input.allowClosedPeriod });
    }

    // Under review, automatic entries wait as drafts (the year-end closing never does).
    if (!input.allowClosedPeriod && (await this.needsApproval(db, created))) return created;
    return this.post(db, created.id, { allowClosedPeriod: input.allowClosedPeriod });
  }
}

/**
 * An automatic entry mirrors its source document (invoice, payment…): it
 * may be posted once its period is open, but never edited, cancelled or
 * deleted by hand — that would leave the document out of the ledger or
 * disagreeing with it. Fix the source document instead.
 */
function assertManual(entry: JournalEntry): void {
  if (entry.source === 'auto') {
    throw new BusinessRuleError(
      `Journal entry "${entry.entryNumber}" was generated automatically and can't be changed by hand.`,
      { code: 'JOURNAL_ENTRY.AUTO_READ_ONLY', params: { entryNumber: entry.entryNumber } },
    );
  }
}
