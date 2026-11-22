import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import {
  ACCOUNTING_SETTINGS_REPOSITORY,
  type AccountingSettingsRepository,
} from '../ports/accounting-settings.repository';
import type { AccountingSettings, UpdateAccountingSettingsInput } from '../../domain/accounting-settings.entity';
import { assertPostableAccount } from '../../../../shared/accounting-mappings/accounting-mapping-guard';
import { ACCOUNTING_SETTINGS_MAPPINGS, type AccountingSettingsMappingColumn } from './account-mapping-usage';

/** `cashAccountId` → `cash_account_id`. */
function toColumn(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/** The Arabic label of a mapping field of UpdateAccountingSettingsInput (falls back to the key). */
export function mappingLabel(key: string): string {
  return ACCOUNTING_SETTINGS_MAPPINGS[toColumn(key) as AccountingSettingsMappingColumn] ?? key;
}

@Injectable()
export class AccountingSettingsService {
  constructor(
    @Inject(ACCOUNTING_SETTINGS_REPOSITORY) private readonly repository: AccountingSettingsRepository,
  ) {}

  get(db: Kysely<TenantDatabase>): Promise<AccountingSettings> {
    return this.repository.getOrCreate(db);
  }

  /**
   * A mapping can only be pointed at an account that takes postings (active, not a group):
   * otherwise every automatic entry using it fails later in the outbox. Only the mappings this
   * request CHANGES are checked, so saving the form never trips over an older mapping the user
   * did not touch (deactivating a mapped account is refused by ChartOfAccountsService anyway).
   */
  async update(db: Kysely<TenantDatabase>, input: UpdateAccountingSettingsInput): Promise<AccountingSettings> {
    const current = await this.repository.getOrCreate(db);
    for (const [key, value] of Object.entries(input)) {
      if (!key.endsWith('AccountId') || typeof value !== 'string') continue;
      if ((current as unknown as Record<string, unknown>)[key] === value) continue;
      await assertPostableAccount(db, value, mappingLabel(key));
    }
    return this.repository.update(db, input);
  }
}
