import type { Kysely } from 'kysely';
import type { ChequeHistoryEventDto } from '@erp-platform/contracts';
import type { ChequeEventsTable, TenantDatabase } from '../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors/domain-errors';
import { localIsoDate } from '../time/local-date';

/**
 * A cheque's history (migration 0156, gap #46): one cheque_events row per step, written in the step's own
 * transaction. Shared by Sales (received cheques) and Purchases (issued cheques), which each own their cheques;
 * the journal entry of each step is keyed by its event id (`<type>:<eventId>`), so a cheque may bounce, be
 * re-presented and bounce again, each with its own entry.
 */
export type ChequeAction = ChequeEventsTable['action'];
export type ChequeSide = { paymentReceivedId: string } | { supplierPaymentId: string };

export async function recordChequeEvent(
  trx: Kysely<TenantDatabase>,
  side: ChequeSide,
  event: { action: ChequeAction; date: string; treasuryId?: string | null; reason?: string | null; details?: unknown; userId: string | null },
): Promise<string> {
  const row = await trx
    .insertInto('cheque_events')
    .values({
      payment_received_id: 'paymentReceivedId' in side ? side.paymentReceivedId : null,
      supplier_payment_id: 'supplierPaymentId' in side ? side.supplierPaymentId : null,
      action: event.action,
      event_date: event.date,
      treasury_id: event.treasuryId ?? null,
      reason: event.reason ?? null,
      details: event.details === undefined ? null : JSON.stringify(event.details),
      created_by_user_id: event.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** The latest event of an action — e.g. the collection being undone (its date and treasury). */
export async function lastChequeEvent(trx: Kysely<TenantDatabase>, side: ChequeSide, action: ChequeAction) {
  let q = trx.selectFrom('cheque_events').selectAll().where('action', '=', action);
  q = 'paymentReceivedId' in side ? q.where('payment_received_id', '=', side.paymentReceivedId) : q.where('supplier_payment_id', '=', side.supplierPaymentId);
  return q.orderBy('created_at', 'desc').executeTakeFirst();
}

export async function listChequeHistory(db: Kysely<TenantDatabase>, side: ChequeSide): Promise<ChequeHistoryEventDto[]> {
  let q = db
    .selectFrom('cheque_events as e')
    .leftJoin('treasuries as t', 't.id', 'e.treasury_id')
    .leftJoin('users as u', 'u.id', 'e.created_by_user_id')
    .select(['e.id', 'e.action', 'e.event_date', 'e.reason', 'e.details', 'e.created_at', 't.name as treasury_name', 'u.full_name as user_name']);
  q = 'paymentReceivedId' in side ? q.where('e.payment_received_id', '=', side.paymentReceivedId) : q.where('e.supplier_payment_id', '=', side.supplierPaymentId);
  const rows = await q.orderBy('e.created_at').execute();
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    date: typeof r.event_date === 'string' ? r.event_date.slice(0, 10) : new Date(r.event_date).toISOString().slice(0, 10),
    treasuryName: r.treasury_name,
    reason: r.reason,
    details: (r.details ?? null) as Record<string, unknown> | null,
    userName: r.user_name,
    createdAt: r.created_at,
  }));
}

/**
 * A collection / clearing whose bank entry is already matched to a bank statement line can't be undone: the bank
 * says the money moved. Unmatch it in the bank reconciliation first. Read-only look at Accounting's tables (no
 * entries when Accounting is off → nothing to check).
 */
export async function assertChequeEntryNotReconciled(db: Kysely<TenantDatabase>, paymentId: string, sourceType: string): Promise<void> {
  const matched = await db
    .selectFrom('bank_statement_lines as b')
    .innerJoin('journal_entry_lines as l', 'l.id', 'b.matched_line_id')
    .innerJoin('journal_entries as j', 'j.id', 'l.journal_entry_id')
    .select('b.id')
    .where('j.source_reference_id', '=', paymentId)
    .where((eb) => eb.or([eb('j.source_reference_type', '=', sourceType), eb('j.source_reference_type', 'like', `${sourceType}:%`)]))
    .executeTakeFirst();
  if (matched) {
    throw new BusinessRuleError('The bank entry of this cheque is already reconciled with a bank statement line.', {
      code: 'CHEQUE.RECONCILED',
    });
  }
}

/** Cheque statuses as the Arabic error messages show them. */
const STATUS_AR: Record<string, string> = {
  in_hand: 'في الخزنة',
  collected: 'محصّل',
  bounced: 'مرتد',
  endorsed: 'مظهّر لمورد',
  issued: 'تحت الدفع',
  cleared: 'اتصرف من البنك',
  voided: 'ملغي',
  draft: 'مسودة',
  cancelled: 'ملغي',
};

/** The step needs the cheque in another status (CHEQUE.WRONG_STATUS). */
export function chequeNotInStatus(
  cheque: { cheque_number: string | null; payment_number: string; cheque_status: string | null; status: string },
  expected: string,
): BusinessRuleError {
  const current = cheque.status === 'voided' ? 'voided' : (cheque.cheque_status ?? cheque.status);
  return new BusinessRuleError(`Cheque "${cheque.cheque_number ?? cheque.payment_number}" is ${current}, not ${expected}.`, {
    code: 'CHEQUE.WRONG_STATUS',
    params: {
      number: cheque.cheque_number ?? cheque.payment_number,
      status: STATUS_AR[current] ?? current,
      expected: STATUS_AR[expected] ?? expected,
    },
  });
}

/** A correction is dated on or after the step it corrects (CHEQUE.DATE_BEFORE_STEP). */
export function assertChequeDateNotBefore(date: string, stepDate: string | Date | null | undefined): void {
  if (!stepDate) return;
  const step = typeof stepDate === 'string' ? stepDate.slice(0, 10) : localIsoDate(stepDate);
  if (date < step) {
    throw new BusinessRuleError(`The date ${date} is before the cheque's last step (${step}).`, {
      code: 'CHEQUE.DATE_BEFORE_STEP',
      params: { date, stepDate: step },
    });
  }
}

/** Cheque number / bank / due date — the only cheque fields that may be fixed after posting (gap #46). */
export interface ChequeDetails {
  number: string | null;
  bank: string | null;
  dueDate: string | null;
}

/** The fields that change, as { field: { from, to } } (empty when nothing changes). */
export function chequeDetailChanges(before: ChequeDetails, after: Partial<ChequeDetails>): Record<string, { from: string | null; to: string | null }> {
  const out: Record<string, { from: string | null; to: string | null }> = {};
  for (const key of ['number', 'bank', 'dueDate'] as const) {
    if (after[key] === undefined) continue;
    const next = after[key] ?? null;
    if ((before[key] ?? null) !== next) out[key] = { from: before[key] ?? null, to: next };
  }
  return out;
}
