import type { Kysely } from 'kysely';
import type { AccountingSettingsTable, TenantDatabase } from '../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors/domain-errors';

/**
 * Up-front checks that the account an automatic journal entry will need is there and can receive
 * postings — run by the operational module at the moment the user acts, so a missing mapping is
 * reported to the person who can fix it instead of failing later in the outbox (Settings ›
 * Background operations) where nobody looks.
 *
 * Read-only access to accounting_settings / chart_of_accounts — configuration data, the same way
 * document-date-guard.ts reads accounting_periods — so modules never call the Accounting module
 * (CLAUDE.md §2.6). Callers run it only while the Accounting feature is effectively enabled.
 */

/** A chart account that cannot take a posting: missing, inactive, or a group (folder). */
export async function assertPostableAccount(db: Kysely<TenantDatabase>, accountId: string, label?: string): Promise<void> {
  const row = await db
    .selectFrom('chart_of_accounts')
    .select(['code', 'name', 'is_active', 'is_group'])
    .where('id', '=', accountId)
    .executeTakeFirst();
  if (row && row.is_active && !row.is_group) return;
  const name = row ? `${row.code} — ${row.name}` : (label ?? accountId);
  throw new BusinessRuleError(`Account "${name}" cannot receive postings.`, {
    code: 'ACCOUNTING_SETTINGS.ACCOUNT_NOT_POSTABLE',
    params: { name },
  });
}

export type AccountingMappingColumn = {
  [K in keyof AccountingSettingsTable]: K extends `${string}_account_id` ? K : never;
}[keyof AccountingSettingsTable];

export interface RequiredMapping {
  column: AccountingMappingColumn;
  /** Arabic label of the mapping, as on Accounting › Settings (e.g. 'مصروف الرواتب والأجور'). */
  label: string;
}

/**
 * Each mapping must be set (ACCOUNTING_SETTINGS.MAPPING_MISSING, same code and {account} param
 * the Accounting listeners' requiredAccount() throws) and point at a postable account.
 */
export async function assertMappingsConfigured(db: Kysely<TenantDatabase>, mappings: RequiredMapping[]): Promise<void> {
  if (mappings.length === 0) return;
  const settings = await db
    .selectFrom('accounting_settings')
    .select(mappings.map((m) => m.column))
    .executeTakeFirst();
  for (const mapping of mappings) {
    const accountId = (settings as Record<string, string | null> | undefined)?.[mapping.column] ?? null;
    if (!accountId) {
      throw new BusinessRuleError(`Account mapping "${mapping.label}" is not configured.`, {
        code: 'ACCOUNTING_SETTINGS.MAPPING_MISSING',
        params: { account: mapping.label },
      });
    }
    await assertPostableAccount(db, accountId, mapping.label);
  }
}

/**
 * A postable account (see assertPostableAccount) of one of the given types — e.g. a category's
 * revenue account must be a revenue account, its inventory account an asset (migration 0135).
 */
export async function assertPostableAccountOfType(
  db: Kysely<TenantDatabase>,
  accountId: string,
  types: readonly ('asset' | 'liability' | 'equity' | 'revenue' | 'expense')[],
  label: string,
): Promise<void> {
  await assertPostableAccount(db, accountId, label);
  const row = await db
    .selectFrom('chart_of_accounts')
    .select(['code', 'name', 'account_type'])
    .where('id', '=', accountId)
    .executeTakeFirstOrThrow();
  if ((types as readonly string[]).includes(row.account_type)) return;
  throw new BusinessRuleError(`Account "${row.code} — ${row.name}" is a ${row.account_type} account; ${label} needs ${types.join(' / ')}.`, {
    code: 'ACCOUNTING_SETTINGS.ACCOUNT_WRONG_TYPE',
    params: { name: `${row.code} — ${row.name}`, account: label },
  });
}
