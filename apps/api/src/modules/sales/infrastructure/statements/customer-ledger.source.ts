import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { parseSnapshot } from '../../../../shared/taxes/line-tax-snapshot';
import { toIsoDay } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import { addDays, openingBalanceEntry } from '../../../../shared/statements/account-statement';
import type { PartyInfo, PartyLedgerSource, PartyLedgerSourceEntry } from '../../../../shared/statements/party-statements';
import { journalPartyEntries } from '../../../../shared/statements/journal-party-entries';

export const CUSTOMER_OPENING_BALANCE_EVENT = 'sales.customer.opening_balance_set';

type LineRow = { unit_price_amount: string; unit_price_currency: string; quantity: string; net_amount: string | null; taxes: unknown };

/** Same rule as the line repositories: lines before migration 0092 have no stored net → price × quantity. */
export function lineForTotals(row: LineRow) {
  const unitPrice = Money.fromMinorUnits(BigInt(row.unit_price_amount), row.unit_price_currency);
  return {
    netAmount:
      row.net_amount !== null
        ? Money.fromMinorUnits(BigInt(row.net_amount), row.unit_price_currency)
        : unitPrice.multiplyByQuantity(Number(row.quantity)),
    taxes: parseSnapshot(row.taxes),
  };
}

export function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k) ?? [];
    list.push(row);
    map.set(k, list);
  }
  return map;
}

/**
 * The customer sub-ledger, read straight from Sales documents: opening
 * balance, posted invoices (incl. POS sales), credit notes, posted receipts.
 * Drafts and cancelled documents never count.
 */
@Injectable()
export class CustomerLedgerSource implements PartyLedgerSource {
  readonly partyKind = 'customer' as const;
  readonly table = 'customers' as const;
  readonly openingBalanceEvent = CUSTOMER_OPENING_BALANCE_EVENT;

  async findParty(db: Kysely<TenantDatabase>, id: string): Promise<PartyInfo | null> {
    const row = await db
      .selectFrom('customers')
      .select(['id', 'name', 'code', 'phone', 'default_currency', 'is_active'])
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? toParty(row) : null;
  }

  async listParties(db: Kysely<TenantDatabase>): Promise<PartyInfo[]> {
    const rows = await db
      .selectFrom('customers')
      .select(['id', 'name', 'code', 'phone', 'default_currency', 'is_active'])
      .orderBy('name')
      .execute();
    return rows.map(toParty);
  }

  async listEntries(db: Kysely<TenantDatabase>, customerId: string | readonly string[] | null): Promise<PartyLedgerSourceEntry[]> {
    // One party, several (a page of a list, gap #59) or every party (null).
    const ids = customerId === null ? null : typeof customerId === 'string' ? [customerId] : [...customerId];
    if (ids && ids.length === 0) return [];
    const entries: PartyLedgerSourceEntry[] = [];

    // Opening balances.
    let customers = db
      .selectFrom('customers')
      .select(['id', 'opening_balance_amount', 'opening_balance_currency', 'opening_balance_date', 'default_currency', 'payment_terms_days']);
    if (ids) customers = customers.where('id', 'in', ids);
    const customerRows = await customers.execute();
    const terms = new Map(customerRows.map((c) => [c.id, c.payment_terms_days]));
    for (const c of customerRows) {
      const opening = openingBalanceEntry(BigInt(c.opening_balance_amount), c.opening_balance_date);
      if (opening) entries.push({ ...opening, partyId: c.id, currency: c.opening_balance_currency ?? c.default_currency });
    }

    // Posted sales invoices (a POS sale is one too).
    let invoices = db
      .selectFrom('sales_invoices as si')
      .innerJoin('sales_orders as so', 'so.id', 'si.sales_order_id')
      .select(['si.id', 'si.invoice_number', 'si.invoice_date', 'si.due_date', 'si.created_at', 'so.customer_id', 'si.grand_total', 'si.total_currency'])
      .where('si.status', '=', 'posted')
      // Stored totals (migration 0148): no line reading, no id list (gap #82). No lines = no total = not a debt.
      .where('si.grand_total', 'is not', null);
    if (ids) invoices = invoices.where('so.customer_id', 'in', ids);
    for (const invoice of await invoices.execute()) {
      const total = Money.fromMinorUnits(BigInt(invoice.grand_total!), invoice.total_currency!);
      const date = invoice.invoice_date ?? localIsoDate(invoice.created_at);
      const termDays = terms.get(invoice.customer_id);
      entries.push({
        partyId: invoice.customer_id,
        currency: total.currency,
        date,
        kind: 'sales_invoice',
        documentId: invoice.id,
        number: invoice.invoice_number,
        reference: null,
        amountMinor: total.toMinorUnits(),
        dueDate: invoice.due_date ?? (termDays ? addDays(date, termDays) : null),
        sequence: invoice.created_at.toISOString(),
      });
    }

    // Credit notes (issued on creation — there is no draft state).
    // Dated on the return's date (what its journal entry uses), not the day it was recorded.
    let creditNotes = db
      .selectFrom('sales_credit_notes as cn')
      .leftJoin('sales_returns as sr', 'sr.id', 'cn.sales_return_id')
      .select(['cn.id', 'cn.credit_note_number', 'cn.customer_id', 'cn.created_at', 'sr.return_date', 'cn.grand_total', 'cn.total_currency'])
      .where('cn.grand_total', 'is not', null);
    if (ids) creditNotes = creditNotes.where('cn.customer_id', 'in', ids);
    for (const note of await creditNotes.execute()) {
      const total = Money.fromMinorUnits(BigInt(note.grand_total!), note.total_currency!);
      entries.push({
        partyId: note.customer_id,
        currency: total.currency,
        date: note.return_date ?? localIsoDate(note.created_at),
        kind: 'sales_credit_note',
        documentId: note.id,
        number: note.credit_note_number,
        reference: null,
        amountMinor: -total.toMinorUnits(),
        dueDate: null,
        sequence: note.created_at.toISOString(),
      });
    }

    // Posted receipts.
    let payments = db
      .selectFrom('payments_received')
      .select(['id', 'payment_number', 'customer_id', 'payment_date', 'reference_number', 'amount_amount', 'amount_currency', 'created_at', 'status', 'cheque_number', 'cheque_status_date', 'settlement_discount_amount', 'void_date', 'void_reason'])
      .where('status', 'in', ['posted', 'bounced', 'voided']);
    if (ids) payments = payments.where('customer_id', 'in', ids);
    for (const payment of await payments.execute()) {
      entries.push({
        partyId: payment.customer_id,
        currency: payment.amount_currency,
        date: payment.payment_date ?? localIsoDate(payment.created_at),
        kind: 'payment_received',
        documentId: payment.id,
        number: payment.payment_number,
        reference: payment.reference_number,
        amountMinor: -BigInt(payment.amount_amount),
        dueDate: null,
        sequence: payment.created_at.toISOString(),
      });
      // Settlement (early-payment) discount given with the receipt (migration 0135): settles like
      // cash, no money moved. A bounce takes it back with the cheque (gap #46): the invoices reopen in full.
      const discount = BigInt(payment.settlement_discount_amount ?? '0');
      if (discount !== 0n) {
        entries.push({
          partyId: payment.customer_id,
          currency: payment.amount_currency,
          date: payment.payment_date ?? localIsoDate(payment.created_at),
          kind: 'settlement_discount',
          documentId: payment.id,
          number: payment.payment_number,
          reference: null,
          amountMinor: -discount,
          dueDate: null,
          sequence: `${payment.created_at.toISOString()}~`,
        });
      }
      // A voided receipt (migration 0141): it stays on the statement, and its cash and settlement
      // discount come back on the void date — the customer owes them again.
      if (payment.status === 'voided') {
        const voidDate = toIsoDay(payment.void_date ?? payment.created_at);
        entries.push({
          partyId: payment.customer_id,
          currency: payment.amount_currency,
          date: voidDate,
          kind: 'payment_received_void',
          documentId: payment.id,
          number: payment.payment_number,
          reference: payment.void_reason,
          amountMinor: BigInt(payment.amount_amount) + discount,
          dueDate: null,
          sequence: `${voidDate}T23:59:59`,
        });
      }
    }

    // Migration 0156 (gap #46): every bounce (the customer owes the cheque and its discount again) and every
    // re-presentation (settled again), on their own dates — the receipt itself stays on the statement.
    let chequeSteps = db
      .selectFrom('cheque_events as e')
      .innerJoin('payments_received as p', 'p.id', 'e.payment_received_id')
      .select(['e.action', 'e.event_date', 'e.created_at', 'e.reason', 'p.id', 'p.payment_number', 'p.customer_id', 'p.amount_amount', 'p.amount_currency', 'p.cheque_number', 'p.settlement_discount_amount'])
      .where('e.action', 'in', ['bounced', 'represented']);
    if (ids) chequeSteps = chequeSteps.where('p.customer_id', 'in', ids);
    for (const step of await chequeSteps.execute()) {
      const amount = BigInt(step.amount_amount) + BigInt(step.settlement_discount_amount ?? '0');
      const date = toIsoDay(step.event_date);
      entries.push({
        partyId: step.customer_id,
        currency: step.amount_currency,
        date,
        kind: step.action === 'bounced' ? 'cheque_bounced' : 'cheque_represented',
        documentId: step.id,
        number: step.payment_number,
        reference: step.action === 'bounced' ? step.cheque_number : step.reason,
        amountMinor: step.action === 'bounced' ? amount : -amount,
        dueDate: null,
        sequence: `${date}T23:59:59~${step.created_at.toISOString()}`,
      });
    }

    // Money paid back to the customer (migration 0113) — raises what they owe back toward zero.
    let refunds = db
      .selectFrom('customer_refunds')
      .select(['id', 'refund_number', 'customer_id', 'refund_date', 'reference', 'amount', 'currency', 'created_at'])
      .where('status', '=', 'posted');
    if (ids) refunds = refunds.where('customer_id', 'in', ids);
    for (const refund of await refunds.execute()) {
      entries.push({
        partyId: refund.customer_id,
        currency: refund.currency,
        date: typeof refund.refund_date === 'string' ? refund.refund_date.slice(0, 10) : localIsoDate(refund.refund_date),
        kind: 'customer_refund',
        documentId: refund.id,
        number: refund.refund_number,
        reference: refund.reference,
        amountMinor: BigInt(refund.amount),
        dueDate: null,
        sequence: refund.created_at.toISOString(),
      });
    }

    // Financial credit notes (migration 0142): credit from the note date; a voided one comes back on its void date.
    let notes = db
      .selectFrom('financial_credit_notes')
      .select(['id', 'note_number', 'customer_id', 'note_date', 'reference', 'total_amount', 'currency', 'status', 'void_date', 'void_reason', 'created_at'])
      .where('status', 'in', ['posted', 'voided']);
    if (ids) notes = notes.where('customer_id', 'in', ids);
    for (const note of await notes.execute()) {
      const noteDate = toIsoDay(note.note_date);
      entries.push({
        partyId: note.customer_id,
        currency: note.currency,
        date: noteDate,
        kind: 'financial_credit_note',
        documentId: note.id,
        number: note.note_number,
        reference: note.reference,
        amountMinor: -BigInt(note.total_amount),
        dueDate: null,
        sequence: note.created_at.toISOString(),
      });
      if (note.status === 'voided') {
        const voidDate = toIsoDay(note.void_date ?? note.created_at);
        entries.push({
          partyId: note.customer_id,
          currency: note.currency,
          date: voidDate,
          kind: 'financial_credit_note_void',
          documentId: note.id,
          number: note.note_number,
          reference: note.void_reason,
          amountMinor: BigInt(note.total_amount),
          dueDate: null,
          sequence: `${voidDate}T23:59:59`,
        });
      }
    }

    // Manual journal lines naming this customer (migration 0132).
    entries.push(...(await journalPartyEntries(db, 'customer', customerId)));

    return entries;
  }
}

function toParty(row: { id: string; name: string; code: string; phone: string | null; default_currency: string; is_active: boolean }): PartyInfo {
  return { id: row.id, name: row.name, code: row.code, phone: row.phone, defaultCurrency: row.default_currency, isActive: row.is_active };
}
