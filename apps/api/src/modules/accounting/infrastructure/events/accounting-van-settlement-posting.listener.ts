import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import {
  VAN_SETTLEMENT_APPROVED,
  VAN_SETTLEMENT_VOIDED,
  type VanSettlementApprovedMetadata,
  type VanSettlementVoidedMetadata,
} from '../../../../shared/events/van-settlement-event';
import { JournalEntriesService } from '../../application/services/journal-entries.service';
import { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import { requiredAccount, resolveTreasuryAccount } from '../../application/services/treasury-account-resolver';
import { loadVariantAccounts } from '../../application/services/posting-accounts';
import type { CreateJournalEntryLineInput } from '../../domain/journal-entry.entity';

const SOURCE_TYPE = 'van_settlement';

interface Leg {
  accountId: string;
  /** + debit, − credit. */
  amount: bigint;
  employeeId?: string | null;
  treasuryId?: string | null;
}

/**
 * Accounting side of the rep's van settlement (migration 0159, see the event file for every line): one entry
 * per settlement, dated the settlement's date, built from what Inventory reported — Inventory never chooses an
 * account. Lines on the same account (and party / treasury) are netted. A void mirrors the entry on its date.
 */
@Injectable()
export class AccountingVanSettlementPostingListener {
  private readonly logger = new Logger(AccountingVanSettlementPostingListener.name);

  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly journalEntries: JournalEntriesService,
    private readonly accountingSettings: AccountingSettingsService,
  ) {}

  @OnOutboxEvent(VAN_SETTLEMENT_APPROVED, { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleApproved(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as VanSettlementApprovedMetadata | undefined;
    if (!m?.number) {
      this.logger.warn(`'${VAN_SETTLEMENT_APPROVED}' "${payload.entityId}" has no metadata — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const legs: Leg[] = [];
    // No treasuryId on the lines: a journal line naming a treasury is itself a treasury movement, and the
    // settlement's cash is already listed by Inventory's VanSettlementMovements.
    const box = async (treasuryId: string) => ({ accountId: await resolveTreasuryAccount(db, settings, { treasuryId, paymentMethod: 'cash' }) });
    const advances = () => requiredAccount(settings.employeeAdvancesAccountId, 'حساب عهد وسلف الموظفين');
    const overShort = () => requiredAccount(settings.cashOverShortAccountId, 'حساب عجز وزيادة النقدية');
    const differences = () => m.reasonAccountId ?? requiredAccount(settings.inventoryAdjustmentAccountId, 'حساب تسويات وفروق المخزون');

    // Cash.
    const handOver = BigInt(m.handOverMinorUnits);
    const difference = BigInt(m.cashDifferenceMinorUnits);
    if (m.cashTreasuryId) {
      const rep = await box(m.cashTreasuryId);
      if (handOver > 0n) {
        legs.push({ ...(await box(m.handOverTreasuryId!)), amount: handOver });
        legs.push({ ...rep, amount: -handOver });
      }
      if (difference > 0n) {
        legs.push({ ...rep, amount: difference });
        legs.push({ accountId: overShort(), amount: -difference });
      } else if (difference < 0n) {
        const shortage = -difference;
        if (m.cashTreatment === 'rep') legs.push({ accountId: advances(), amount: shortage });
        else if (m.cashTreatment === 'paid') legs.push({ ...(await box(m.handOverTreasuryId!)), amount: shortage });
        else legs.push({ accountId: overShort(), amount: shortage });
        legs.push({ ...rep, amount: -shortage });
      }
    }

    // Stock: inventory per variant (its category's account), the charge against the rep / the box / the reason.
    const variants = await loadVariantAccounts(db, m.stock.map((s) => s.productVariantId));
    const inventoryDefault = requiredAccount(settings.inventoryAccountId, 'حساب المخزون');
    let shortageCost = 0n;
    for (const line of m.stock) {
      const inventory = variants.accountFor(line.productVariantId, 'inventory', inventoryDefault);
      const shortage = BigInt(line.shortageCostMinorUnits);
      const surplus = BigInt(line.surplusCostMinorUnits);
      if (shortage > 0n) legs.push({ accountId: inventory, amount: -shortage });
      if (surplus > 0n) {
        legs.push({ accountId: inventory, amount: surplus });
        legs.push({ accountId: differences(), amount: -surplus });
      }
      shortageCost += shortage;
    }
    if (shortageCost > 0n) {
      const charge = m.stockTreatment === 'expense' ? shortageCost : BigInt(m.stockChargeMinorUnits);
      if (m.stockTreatment === 'rep') legs.push({ accountId: advances(), amount: charge });
      else if (m.stockTreatment === 'paid') legs.push({ ...(await box(m.handOverTreasuryId!)), amount: charge });
      else legs.push({ accountId: differences(), amount: charge });
      // Charged above cost: other income; below cost: the gap is a van shortage loss.
      if (charge > shortageCost) legs.push({ accountId: requiredAccount(settings.otherIncomeAccountId, 'حساب الإيرادات الأخرى'), amount: -(charge - shortageCost) });
      else if (charge < shortageCost) legs.push({ accountId: differences(), amount: shortageCost - charge });
    }

    const lines = net(legs);
    if (lines.length === 0) return;
    await this.assertPostable(db, lines.map((l) => l.accountId));
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      branchId: m.branchId,
      description: `تسوية المندوب ${m.number} — ${m.repName}`,
      lines,
      sourceReferenceType: SOURCE_TYPE,
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent(VAN_SETTLEMENT_VOIDED, { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as VanSettlementVoidedMetadata | undefined;
    if (!m?.voidDate) {
      this.logger.warn(`'${VAN_SETTLEMENT_VOIDED}' "${payload.entityId}" has no date — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const label = `إلغاء تسوية المندوب ${m.number}`;
    const reversed = await this.journalEntries.reverseAutoEntriesOf(db, payload.entityId, {
      sourceReferenceTypes: [SOURCE_TYPE],
      entryDate: m.voidDate,
      description: m.reason ? `${label} (${m.reason})` : label,
    });
    if (reversed === 0) {
      // The approval's entry is still in the outbox: retry after it.
      throw new BusinessRuleError(`The entry of ${label} is not posted yet — its reversal waits for it.`, {
        code: 'JOURNAL_ENTRY.VOID_BEFORE_POSTING',
        params: { number: m.number },
      });
    }
  }

  private async assertPostable(db: ReturnType<TenantConnectionManager['getClient']>, accountIds: string[]): Promise<void> {
    const rows = await db.selectFrom('chart_of_accounts').select(['id', 'name', 'is_active', 'is_group']).where('id', 'in', [...new Set(accountIds)]).execute();
    for (const id of new Set(accountIds)) {
      const row = rows.find((r) => r.id === id);
      if (!row || !row.is_active || row.is_group) {
        throw new BusinessRuleError(`Account "${row?.name ?? id}" cannot receive postings.`, {
          code: 'ACCOUNTING_SETTINGS.ACCOUNT_NOT_POSTABLE',
          params: { name: row?.name ?? id },
        });
      }
    }
  }
}

/** Nets the legs per account + party + treasury, debits first. */
export function net(legs: readonly Leg[]): CreateJournalEntryLineInput[] {
  const sums = new Map<string, Leg>();
  for (const leg of legs) {
    if (leg.amount === 0n) continue;
    const key = `${leg.accountId}|${leg.employeeId ?? ''}|${leg.treasuryId ?? ''}`;
    const current = sums.get(key);
    sums.set(key, current ? { ...current, amount: current.amount + leg.amount } : { ...leg });
  }
  const lines: CreateJournalEntryLineInput[] = [];
  for (const leg of sums.values()) {
    if (leg.amount === 0n) continue;
    lines.push({
      accountId: leg.accountId,
      debitAmountMinorUnits: leg.amount > 0n ? leg.amount.toString() : '0',
      creditAmountMinorUnits: leg.amount < 0n ? (-leg.amount).toString() : '0',
      ...(leg.employeeId ? { employeeId: leg.employeeId } : {}),
      ...(leg.treasuryId ? { treasuryId: leg.treasuryId } : {}),
    });
  }
  return lines.sort((a, b) => (a.debitAmountMinorUnits === '0' ? 1 : 0) - (b.debitAmountMinorUnits === '0' ? 1 : 0));
}
