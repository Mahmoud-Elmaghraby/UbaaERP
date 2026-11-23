import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { localIsoDate } from '../../../../shared/time/local-date';
import { featureGatedOutboxEvents } from '../../../../shared/events/on-outbox-event.decorator';

/** What still has to reach the ledger for a date range before it can be closed safely. */
export interface PeriodPendingWork {
  /** Journal entries still in draft (manual drafts and automatic entries awaiting review). */
  drafts: number;
  /** Outbox events not yet processed (pending, or being processed right now). */
  pending: number;
  /** Outbox events that gave up after their retries — their journal entry never got written. */
  failed: number;
}

export function hasPendingWork(work: PeriodPendingWork): boolean {
  return work.drafts > 0 || work.pending > 0 || work.failed > 0;
}

/**
 * Metadata keys an outbox event carries its business date in — the date the Accounting listeners
 * book its journal entry on — most specific first. An event naming none of them is booked on the
 * day it happened (occurredAt), as the listeners do.
 */
const EVENT_DATE_KEYS = [
  'entryDate',
  // Migration 0141: a voided payment's mirror entry is dated on the void date.
  'voidDate',
  'date',
  'receivedDate',
  'deliveryDate',
  'returnDate',
  'refundDate',
  'statementDate',
  'voucherDate',
  'paymentDate',
  'invoiceDate',
  'countDate',
  'adjustmentDate',
  'transferDate',
] as const;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/** The business date ('YYYY-MM-DD') of an outbox event's payload (a serialized DomainEventPayload). */
export function outboxEventDate(payload: unknown, eventType?: string): string | null {
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload) as unknown;
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as { metadata?: unknown; occurredAt?: unknown };
  const metadata = event.metadata && typeof event.metadata === 'object' ? (event.metadata as Record<string, unknown>) : {};
  const occurred =
    typeof event.occurredAt === 'string' || event.occurredAt instanceof Date ? new Date(event.occurredAt) : null;
  // A voucher cancellation is booked on max(the day it happened, the voucher date) — as its listener does.
  if (eventType === 'treasury.voucher.cancelled' && occurred && !Number.isNaN(occurred.getTime())) {
    const voucherDate = typeof metadata.voucherDate === 'string' ? metadata.voucherDate.slice(0, 10) : '';
    const cancelledOn = localIsoDate(occurred);
    return cancelledOn > voucherDate ? cancelledOn : voucherDate;
  }
  for (const key of EVENT_DATE_KEYS) {
    const value = metadata[key];
    if (typeof value === 'string' && ISO_DAY.test(value)) return value.slice(0, 10);
  }
  if (typeof event.occurredAt === 'string' || event.occurredAt instanceof Date) {
    const moment = new Date(event.occurredAt);
    if (!Number.isNaN(moment.getTime())) return localIsoDate(moment);
  }
  return null;
}

/**
 * Counts, for dates inside [startDate, endDate], the draft journal entries and the outbox events
 * that have not reached the ledger yet (pending / processing) or never will without help (failed).
 * Read-only. Outbox rows carry their date inside the JSON payload under different keys per event
 * type, so the (few) unprocessed rows are read and dated here rather than in SQL.
 */
export async function countPeriodPendingWork(
  db: Kysely<TenantDatabase>,
  startDate: string,
  endDate: string,
): Promise<PeriodPendingWork> {
  const drafts = await db
    .selectFrom('journal_entries')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('status', '=', 'draft')
    .where('entry_date', '>=', startDate)
    .where('entry_date', '<=', endDate)
    .executeTakeFirst();

  // Only events an Accounting listener consumes: a failed stock or cost-correction event is not
  // the ledger's business (pre-go-live review).
  const accountingEvents = featureGatedOutboxEvents('accounting');
  const events = accountingEvents.length
    ? await db
        .selectFrom('outbox_events')
        .select(['status', 'payload', 'event_type'])
        .where('status', 'in', ['pending', 'processing', 'failed'])
        .where('event_type', 'in', accountingEvents)
        .execute()
    : [];

  // A later allocation books its exchange differences on the PAYMENT's date, which the event doesn't carry.
  const allocationPaymentDates = await allocationDates(db, events);

  let pending = 0;
  let failed = 0;
  for (const event of events) {
    const date = allocationPaymentDates.get(event.payload as unknown) ?? outboxEventDate(event.payload, event.event_type);
    if (!date || date < startDate || date > endDate) continue;
    if (event.status === 'failed') failed += 1;
    else pending += 1;
  }
  return { drafts: Number(drafts?.count ?? 0), pending, failed };
}

const ALLOCATION_EVENTS: Record<string, 'payments_received' | 'supplier_payments'> = {
  'sales.payment_received.allocated': 'payments_received',
  'purchases.supplier_payment.allocated': 'supplier_payments',
};

/** payment_date of the payment behind each allocation event (keyed by the event's payload object). */
async function allocationDates(
  db: Kysely<TenantDatabase>,
  events: { event_type: string; payload: unknown }[],
): Promise<Map<unknown, string>> {
  const out = new Map<unknown, string>();
  for (const event of events) {
    const table = ALLOCATION_EVENTS[event.event_type];
    if (!table) continue;
    const payload = (typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload) as { entityId?: string } | null;
    if (!payload?.entityId) continue;
    const row = await db.selectFrom(table).select('payment_date').where('id', '=', payload.entityId).executeTakeFirst();
    const date = row?.payment_date as unknown;
    if (typeof date === 'string') out.set(event.payload, date.slice(0, 10));
    else if (date instanceof Date) out.set(event.payload, localIsoDate(date));
  }
  return out;
}
