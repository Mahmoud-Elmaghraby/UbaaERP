import { Injectable, Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import {
  FLEET_COST_POSTED,
  FLEET_COST_SOURCE_TYPES,
  FLEET_COST_VOIDED,
  type FleetCostPostedMetadata,
  type FleetCostVoidedMetadata,
} from '../../../../shared/events/fleet-cost-event';
import { JournalEntriesService } from '../../application/services/journal-entries.service';
import { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import { requiredAccount, resolveTreasuryAccount } from '../../application/services/treasury-account-resolver';
import type { CreateJournalEntryLineInput } from '../../domain/journal-entry.entity';

/**
 * Accounting side of the fleet's costs (migration 0161, see shared/events/fleet-cost-event.ts): fuel paid from a
 * treasury, a station's bill, a paid maintenance record or renewal. Fleet reports the expense items, cost centres
 * and who was paid; Accounting picks only the treasury's account and the payables account. Expense lines on the
 * same account and cost centre are netted. The payables line names the supplier (its statement picks it up); no
 * line names the treasury, since Fleet's own treasury movements already list the cash.
 */
@Injectable()
export class AccountingFleetPostingListener {
  private readonly logger = new Logger(AccountingFleetPostingListener.name);

  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly journalEntries: JournalEntriesService,
    private readonly accountingSettings: AccountingSettingsService,
  ) {}

  @OnOutboxEvent(FLEET_COST_POSTED, { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handlePosted(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as FleetCostPostedMetadata | undefined;
    if (!m?.lines?.length || !m.credit) {
      this.logger.warn(`'${FLEET_COST_POSTED}' "${payload.entityId}" has no lines — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const lines = fleetCostLines(m, {
      expenseAccount: (line) => requiredAccount(line.categoryAccountId, `حساب البند "${line.categoryName ?? ''}"`),
      creditAccount:
        m.credit.kind === 'treasury'
          ? await resolveTreasuryAccount(db, settings, { treasuryId: m.credit.treasuryId })
          : requiredAccount(settings.accountsPayableAccountId, 'حساب الموردين'),
    });
    if (lines.length === 0) return;
    await assertPostable(db, lines.map((l) => l.accountId));
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      branchId: m.branchId,
      description: m.description,
      lines,
      sourceReferenceType: FLEET_COST_SOURCE_TYPES[m.document],
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent(FLEET_COST_VOIDED, { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as FleetCostVoidedMetadata | undefined;
    if (!m?.voidDate || !m.document) {
      this.logger.warn(`'${FLEET_COST_VOIDED}' "${payload.entityId}" has no date — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const label = `إلغاء ${m.number}`;
    // The mirror keeps every line's cost centre, branch and supplier (reverseAutoEntriesOf carries the parties).
    const reversed = await this.journalEntries.reverseAutoEntriesOf(db, payload.entityId, {
      sourceReferenceTypes: [FLEET_COST_SOURCE_TYPES[m.document]],
      entryDate: m.voidDate,
      description: m.reason ? `${label} (${m.reason})` : label,
    });
    if (reversed === 0) {
      // The posting's entry is still in the outbox: retry after it.
      throw new BusinessRuleError(`The entry of ${m.number} is not posted yet — its reversal waits for it.`, {
        code: 'JOURNAL_ENTRY.VOID_BEFORE_POSTING',
        params: { number: m.number },
      });
    }
  }
}

/**
 * The entry's lines: one debit per expense account + cost centre (netted), one credit for the total — on the
 * treasury's account, or on payables naming the supplier. Pure, exported for its unit test.
 */
export function fleetCostLines(
  m: Pick<FleetCostPostedMetadata, 'credit' | 'lines'>,
  accounts: { expenseAccount: (line: FleetCostPostedMetadata['lines'][number]) => string; creditAccount: string },
): CreateJournalEntryLineInput[] {
  const debits = new Map<string, { accountId: string; costCenterId: string | null; amount: bigint }>();
  let total = 0n;
  for (const line of m.lines) {
    const amount = BigInt(line.amountMinorUnits);
    if (amount <= 0n) continue;
    const accountId = accounts.expenseAccount(line);
    const key = `${accountId}|${line.costCenterId ?? ''}`;
    const current = debits.get(key);
    debits.set(key, { accountId, costCenterId: line.costCenterId, amount: (current?.amount ?? 0n) + amount });
    total += amount;
  }
  if (total === 0n) return [];
  const lines: CreateJournalEntryLineInput[] = [...debits.values()].map((d) => ({
    accountId: d.accountId,
    debitAmountMinorUnits: d.amount.toString(),
    creditAmountMinorUnits: '0',
    ...(d.costCenterId ? { costCenterId: d.costCenterId } : {}),
  }));
  lines.push({
    accountId: accounts.creditAccount,
    debitAmountMinorUnits: '0',
    creditAmountMinorUnits: total.toString(),
    ...(m.credit.kind === 'supplier' ? { supplierId: m.credit.supplierId } : {}),
  });
  return lines;
}

async function assertPostable(db: Kysely<TenantDatabase>, accountIds: string[]): Promise<void> {
  const ids = [...new Set(accountIds)];
  const rows = await db.selectFrom('chart_of_accounts').select(['id', 'name', 'is_active', 'is_group']).where('id', 'in', ids).execute();
  for (const id of ids) {
    const row = rows.find((r) => r.id === id);
    if (!row || !row.is_active || row.is_group) {
      throw new BusinessRuleError(`Account "${row?.name ?? id}" cannot receive postings.`, {
        code: 'ACCOUNTING_SETTINGS.ACCOUNT_NOT_POSTABLE',
        params: { name: row?.name ?? id },
      });
    }
  }
}
