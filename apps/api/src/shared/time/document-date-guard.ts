import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors/domain-errors';
import { localIsoDate } from './local-date';
import { AppSettingsRepository } from '../app-settings/app-settings.repository';

/** The plan feature key of the Accounting module (shared/plans/feature-catalog.ts — FEATURES.ACCOUNTING). */
const ACCOUNTING_FEATURE_KEY = 'accounting';

export interface DocumentDateCheck {
  /**
   * Also refuse a date after today unless the settings hub allows future-dated documents
   * ('documents.allowFutureDates'). Off by default: most create/update requests already pass
   * DocumentDateGuard; stock documents and treasury vouchers turn it on.
   */
  future?: boolean;
}

/**
 * The one date check every module runs at the moment a document is posted / confirmed — the
 * moment it moves stock or balances and hands the ledger an outbox event:
 *  - (optionally) not in the future, see DocumentDateCheck.future;
 *  - not inside a CLOSED accounting period. Otherwise the document would post, stock and balances
 *    would move, and its automatic journal entry would then fail in the outbox
 *    (JournalEntriesService refuses to post into a closed period) — books and operations out of
 *    step with nobody told.
 *
 * Read-only access to accounting_periods / tenant_feature_toggles, so the operational modules
 * never call the Accounting module (CLAUDE.md §2.6). No period covering the date → allowed
 * (Accounting not set up yet). The Accounting module switched off by the tenant → allowed (its
 * periods are not in force). A missing date means "today" and is checked as such. Pass the
 * transaction the posting runs in, so the check and the posting see the same period status.
 */
export async function assertDocumentDate(
  db: Kysely<TenantDatabase>,
  date: string | Date | null | undefined,
  check: DocumentDateCheck = {},
): Promise<void> {
  const day = toIsoDay(date);
  if (check.future && day > localIsoDate() && !(await new AppSettingsRepository().get(db, 'documents.allowFutureDates'))) {
    throw new BusinessRuleError(`Document date ${day} is in the future.`, {
      code: 'DOCUMENT_DATE.IN_FUTURE',
      params: { date: day },
    });
  }
  const period = await db
    .selectFrom('accounting_periods')
    .select(['name', 'status'])
    .where('start_date', '<=', day)
    .where('end_date', '>=', day)
    // Inside the posting's transaction: a concurrent close (FOR UPDATE) waits until this posting
    // commits, so its pending-work count sees our outbox row — or we see 'closed'.
    .forShare()
    .executeTakeFirst();
  if (!period || period.status === 'open') return;
  if (!(await accountingEnabled(db))) return;
  throw new BusinessRuleError(`Accounting period "${period.name}" is closed — cannot record a document dated ${day}.`, {
    code: 'DOCUMENT_DATE.PERIOD_CLOSED',
    params: { name: period.name, date: day },
  });
}

/** Tenant toggle (Layer 2): an explicit `enabled = false` row switches Accounting off; no row = on. */
async function accountingEnabled(db: Kysely<TenantDatabase>): Promise<boolean> {
  const toggle = await db
    .selectFrom('tenant_feature_toggles')
    .select('enabled')
    .where('feature_key', '=', ACCOUNTING_FEATURE_KEY)
    .executeTakeFirst();
  return toggle?.enabled !== false;
}

/** 'YYYY-MM-DD' of a date-only string, a timestamp string or a Date (local business date); empty → today. */
export function toIsoDay(date: string | Date | null | undefined): string {
  if (!date) return localIsoDate();
  if (date instanceof Date) return localIsoDate(date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? date.slice(0, 10) : localIsoDate(parsed);
}
