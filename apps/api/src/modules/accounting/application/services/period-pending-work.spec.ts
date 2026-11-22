import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { localIsoDate } from '../../../../shared/time/local-date';
import { countPeriodPendingWork, hasPendingWork, outboxEventDate } from './period-pending-work';

// Accounting-gated event types are registered by the listeners' decorators at boot; here, a fixed list.
jest.mock('../../../../shared/events/on-outbox-event.decorator', () => ({
  featureGatedOutboxEvents: () => ['test.accounting'],
}));

describe('outboxEventDate', () => {
  it('reads the business date the listeners book on', () => {
    expect(outboxEventDate({ metadata: { invoiceDate: '2026-09-05' }, occurredAt: '2026-10-01T10:00:00.000Z' })).toBe('2026-09-05');
    expect(outboxEventDate({ metadata: { voucherDate: '2026-08-31' } })).toBe('2026-08-31');
    expect(outboxEventDate({ metadata: { refundDate: '2026-07-01' } })).toBe('2026-07-01');
  });

  it('prefers the explicit entry / action date over the document date', () => {
    // A cheque collected on 10 Oct for a receipt dated 5 Sep is booked on 10 Oct.
    expect(outboxEventDate({ metadata: { date: '2026-10-10', paymentDate: '2026-09-05' } })).toBe('2026-10-10');
  });

  it('falls back to the day the event happened', () => {
    const occurredAt = new Date(2026, 8, 30, 23, 30);
    expect(outboxEventDate({ metadata: {}, occurredAt: occurredAt.toISOString() })).toBe(localIsoDate(occurredAt));
  });

  it('skips null dates and reads a JSON string payload', () => {
    expect(outboxEventDate(JSON.stringify({ metadata: { invoiceDate: null, paymentDate: '2026-02-03' } }))).toBe('2026-02-03');
    expect(outboxEventDate(null)).toBeNull();
    expect(outboxEventDate('not json')).toBeNull();
  });

  it('books a voucher cancellation on the later of the cancel day and the voucher date', () => {
    const late = { metadata: { voucherDate: '2026-08-10' }, occurredAt: '2026-09-02T09:00:00.000Z' };
    expect(outboxEventDate(late, 'treasury.voucher.cancelled')).toBe('2026-09-02');
    const early = { metadata: { voucherDate: '2026-12-01' }, occurredAt: '2026-09-02T09:00:00.000Z' };
    expect(outboxEventDate(early, 'treasury.voucher.cancelled')).toBe('2026-12-01');
  });
});

describe('countPeriodPendingWork', () => {
  function fakeDb(drafts: number, events: Array<{ status: string; payload: unknown }>) {
    const query = (table: string) => {
      const q = {
        select: () => q,
        where: () => q,
        executeTakeFirst: async () => (table === 'journal_entries' ? { count: String(drafts) } : undefined),
        execute: async () => (table === 'outbox_events' ? events : []),
      };
      return q;
    };
    return { selectFrom: (table: string) => query(table) } as unknown as Kysely<TenantDatabase>;
  }

  it('counts drafts and the unprocessed events dated inside the range', async () => {
    const db = fakeDb(4, [
      { status: 'pending', payload: { metadata: { invoiceDate: '2026-09-05' } } },
      { status: 'processing', payload: { metadata: { paymentDate: '2026-09-30' } } },
      { status: 'failed', payload: { metadata: { voucherDate: '2026-09-01' } } },
      { status: 'failed', payload: { metadata: { voucherDate: '2026-10-01' } } },
      { status: 'pending', payload: { metadata: { invoiceDate: '2026-08-31' } } },
    ]);
    const work = await countPeriodPendingWork(db, '2026-09-01', '2026-09-30');
    expect(work).toEqual({ drafts: 4, pending: 2, failed: 1 });
    expect(hasPendingWork(work)).toBe(true);
  });

  it('nothing pending', async () => {
    const work = await countPeriodPendingWork(fakeDb(0, []), '2026-09-01', '2026-09-30');
    expect(hasPendingWork(work)).toBe(false);
  });
});
