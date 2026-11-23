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
import { calculateSalesInvoiceTotal } from '../../domain/sales-invoice.entity';
import { calculateSalesCreditNoteTotals } from '../../domain/sales-credit-note.entity';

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

  async listEntries(db: Kysely<TenantDatabase>, customerId: string | null): Promise<PartyLedgerSourceEntry[]> {
    const entries: PartyLedgerSourceEntry[] = [];

    // Opening balances.
    let customers = db
      .selectFrom('customers')
      .select(['id', 'opening_balance_amount', 'opening_balance_currency', 'opening_balance_date', 'default_currency', 'payment_terms_days']);
    if (customerId) customers = customers.where('id', '=', customerId);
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
      .select(['si.id', 'si.invoice_number', 'si.invoice_date', 'si.due_date', 'si.created_at', 'so.customer_id'])
      .where('si.status', '=', 'posted');
    if (customerId) invoices = invoices.where('so.customer_id', '=', customerId);
    const invoiceRows = await invoices.execute();
    if (invoiceRows.length > 0) {
      const lines = await db
        .selectFrom('sales_invoice_lines')
        .select(['sales_invoice_id', 'unit_price_amount', 'unit_price_currency', 'quantity_invoiced as quantity', 'net_amount', 'taxes'])
        .where('sales_invoice_id', 'in', invoiceRows.map((i) => i.id))
        .execute();
      const linesByInvoice = groupBy(lines, (l) => l.sales_invoice_id);
      for (const invoice of invoiceRows) {
        const invoiceLines = linesByInvoice.get(invoice.id);
        if (!invoiceLines?.length) continue;
        const total = calculateSalesInvoiceTotal(invoiceLines.map(lineForTotals));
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
    }

    // Credit notes (issued on creation — there is no draft state).
    // Dated on the return's date (what its journal entry uses), not the day it was recorded.
    let creditNotes = db
      .selectFrom('sales_credit_notes as cn')
      .leftJoin('sales_returns as sr', 'sr.id', 'cn.sales_return_id')
      .select(['cn.id', 'cn.credit_note_number', 'cn.customer_id', 'cn.created_at', 'sr.return_date']);
    if (customerId) creditNotes = creditNotes.where('cn.customer_id', '=', customerId);
    const creditNoteRows = await creditNotes.execute();
    if (creditNoteRows.length > 0) {
      const lines = await db
        .selectFrom('sales_credit_note_lines')
        .select(['sales_credit_note_id', 'unit_price_amount', 'unit_price_currency', 'quantity', 'net_amount', 'taxes'])
        .where('sales_credit_note_id', 'in', creditNoteRows.map((c) => c.id))
        .execute();
      const linesByNote = groupBy(lines, (l) => l.sales_credit_note_id);
      for (const note of creditNoteRows) {
        const noteLines = linesByNote.get(note.id);
        if (!noteLines?.length) continue;
        const total = calculateSalesCreditNoteTotals(noteLines.map(lineForTotals)).totalAmount;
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
    }

    // Posted receipts.
    let payments = db
      .selectFrom('payments_received')
      .select(['id', 'payment_number', 'customer_id', 'payment_date', 'reference_number', 'amount_amount', 'amount_currency', 'created_at', 'status', 'cheque_number', 'cheque_status_date', 'settlement_discount_amount', 'void_date', 'void_reason'])
      .where('status', 'in', ['posted', 'bounced', 'voided']);
    if (customerId) payments = payments.where('customer_id', '=', customerId);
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
      // cash, no money moved. It stays even if a cheque bounces — only the cheque amount comes back.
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
      // A bounced cheque: the receipt stays on the statement, and the customer owes it again from the bounce date.
      if (payment.status === 'bounced') {
        const bounceDate = payment.cheque_status_date ? String(payment.cheque_status_date).slice(0, 10) : localIsoDate(payment.created_at);
        entries.push({
          partyId: payment.customer_id,
          currency: payment.amount_currency,
          date: bounceDate,
          kind: 'cheque_bounced',
          documentId: payment.id,
          number: payment.payment_number,
          reference: payment.cheque_number,
          amountMinor: BigInt(payment.amount_amount),
          dueDate: null,
          sequence: `${bounceDate}T23:59:59`,
        });
      }
    }

    // Money paid back to the customer (migration 0113) — raises what they owe back toward zero.
    let refunds = db
      .selectFrom('customer_refunds')
      .select(['id', 'refund_number', 'customer_id', 'refund_date', 'reference', 'amount', 'currency', 'created_at'])
      .where('status', '=', 'posted');
    if (customerId) refunds = refunds.where('customer_id', '=', customerId);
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
    if (customerId) notes = notes.where('customer_id', '=', customerId);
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
