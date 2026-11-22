import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { assertDocumentDate, toIsoDay } from './document-date-guard';
import { localIsoDate } from './local-date';

/**
 * A Kysely stand-in: accounting_periods returns `period`, tenant_feature_toggles the accounting
 * toggle row, app_settings 'documents.allowFutureDates'. Records the date the period was looked up for.
 */
function fakeDb(options: { period?: { name: string; status: string }; accountingEnabled?: boolean; allowFutureDates?: boolean }) {
  const lookedUp: unknown[] = [];
  const query = (table: string) => {
    const q = {
      select: () => q,
      where: (column: string, _op: string, value: unknown) => {
        if (table === 'accounting_periods' && column === 'start_date') lookedUp.push(value);
        return q;
      },
      forShare: () => q,
      executeTakeFirst: async () => {
        if (table === 'accounting_periods') return options.period;
        if (table === 'tenant_feature_toggles') {
          return options.accountingEnabled === undefined ? undefined : { enabled: options.accountingEnabled };
        }
        if (table === 'app_settings') return options.allowFutureDates === undefined ? undefined : { value: options.allowFutureDates };
        return undefined;
      },
    };
    return q;
  };
  const db = { selectFrom: (table: string) => query(table) } as unknown as Kysely<TenantDatabase>;
  return { db, lookedUp };
}

function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return localIsoDate(d);
}

describe('assertDocumentDate', () => {
  it('accepts a date in an open period', async () => {
    const { db } = fakeDb({ period: { name: 'سبتمبر 2026', status: 'open' } });
    await expect(assertDocumentDate(db, '2026-09-05')).resolves.toBeUndefined();
  });

  it('accepts a date no period covers (accounting not set up)', async () => {
    const { db } = fakeDb({});
    await expect(assertDocumentDate(db, '2020-01-01')).resolves.toBeUndefined();
  });

  it('refuses a date inside a closed period', async () => {
    const { db } = fakeDb({ period: { name: 'سبتمبر 2026', status: 'closed' } });
    await expect(assertDocumentDate(db, '2026-09-05')).rejects.toMatchObject({
      code: 'DOCUMENT_DATE.PERIOD_CLOSED',
      params: { name: 'سبتمبر 2026', date: '2026-09-05' },
    });
  });

  it('refuses a closed period when the accounting module is explicitly on', async () => {
    const { db } = fakeDb({ period: { name: 'سبتمبر 2026', status: 'closed' }, accountingEnabled: true });
    await expect(assertDocumentDate(db, '2026-09-05')).rejects.toMatchObject({ code: 'DOCUMENT_DATE.PERIOD_CLOSED' });
  });

  it('ignores closed periods while the tenant has switched accounting off', async () => {
    const { db } = fakeDb({ period: { name: 'سبتمبر 2026', status: 'closed' }, accountingEnabled: false });
    await expect(assertDocumentDate(db, '2026-09-05')).resolves.toBeUndefined();
  });

  it('checks a missing date as today', async () => {
    const { db, lookedUp } = fakeDb({});
    await assertDocumentDate(db, null);
    expect(lookedUp).toEqual([localIsoDate()]);
  });

  it('does not apply the future-date rule unless asked', async () => {
    const { db } = fakeDb({ allowFutureDates: false });
    await expect(assertDocumentDate(db, tomorrow())).resolves.toBeUndefined();
  });

  it('refuses a future date when asked and the settings forbid it', async () => {
    const { db } = fakeDb({ allowFutureDates: false });
    await expect(assertDocumentDate(db, tomorrow(), { future: true })).rejects.toMatchObject({ code: 'DOCUMENT_DATE.IN_FUTURE' });
  });

  it('accepts a future date when the settings allow it', async () => {
    const { db } = fakeDb({ allowFutureDates: true });
    await expect(assertDocumentDate(db, tomorrow(), { future: true })).resolves.toBeUndefined();
  });
});

describe('toIsoDay', () => {
  it('keeps a date-only string', () => {
    expect(toIsoDay('2026-03-31')).toBe('2026-03-31');
  });

  it('dates a Date by the local business day', () => {
    const moment = new Date(2026, 2, 31, 23, 30);
    expect(toIsoDay(moment)).toBe('2026-03-31');
  });

  it('treats an empty value as today', () => {
    expect(toIsoDay(undefined)).toBe(localIsoDate());
    expect(toIsoDay('')).toBe(localIsoDate());
  });
});
