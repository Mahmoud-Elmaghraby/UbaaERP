import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { toIsoDay } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import { addDays, openingBalanceEntry } from '../../../../shared/statements/account-statement';
import type { PartyInfo, PartyLedgerSource, PartyLedgerSourceEntry } from '../../../../shared/statements/party-statements';
import { journalPartyEntries } from '../../../../shared/statements/journal-party-entries';

export const SUPPLIER_OPENING_BALANCE_EVENT = 'purchases.supplier.opening_balance_set';

/**
 * The supplier sub-ledger, read straight from Purchases documents: opening
 * balance, posted purchase invoices (له), debit notes of purchase returns and
 * posted supplier payments (عليه).
 * Drafts and cancelled documents never count.
 */
@Injectable()
export class SupplierLedgerSource implements PartyLedgerSource {
  readonly partyKind = 'supplier' as const;
  readonly table = 'suppliers' as const;
  readonly openingBalanceEvent = SUPPLIER_OPENING_BALANCE_EVENT;

  async findParty(db: Kysely<TenantDatabase>, id: string): Promise<PartyInfo | null> {
    const row = await db
      .selectFrom('suppliers')
      .select(['id', 'name', 'code', 'phone', 'default_currency', 'is_active'])
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? toParty(row) : null;
  }

  async listParties(db: Kysely<TenantDatabase>): Promise<PartyInfo[]> {
    const rows = await db
      .selectFrom('suppliers')
      .select(['id', 'name', 'code', 'phone', 'default_currency', 'is_active'])
      .orderBy('name')
      .execute();
    return rows.map(toParty);
  }

  async listEntries(db: Kysely<TenantDatabase>, supplierId: string | readonly string[] | null): Promise<PartyLedgerSourceEntry[]> {
    // One party, several (a page of a list, gap #59) or every party (null).
    const ids = supplierId === null ? null : typeof supplierId === 'string' ? [supplierId] : [...supplierId];
    if (ids && ids.length === 0) return [];
    const entries: PartyLedgerSourceEntry[] = [];

    let suppliers = db
      .selectFrom('suppliers')
      .select(['id', 'opening_balance_amount', 'opening_balance_currency', 'opening_balance_date', 'default_currency', 'payment_terms_days']);
    if (ids) suppliers = suppliers.where('id', 'in', ids);
    const supplierRows = await suppliers.execute();
    const terms = new Map(supplierRows.map((s) => [s.id, s.payment_terms_days]));
    for (const s of supplierRows) {
      const opening = openingBalanceEntry(BigInt(s.opening_balance_amount), s.opening_balance_date);
      if (opening) entries.push({ ...opening, partyId: s.id, currency: s.opening_balance_currency ?? s.default_currency });
    }

    // Stored totals (migration 0148): no line reading, no id list (gap #82). No lines = no total = no debt.
    let invoices = db
      .selectFrom('purchase_invoices as pi')
      .innerJoin('purchase_orders as po', 'po.id', 'pi.purchase_order_id')
      .select(['pi.id', 'pi.invoice_number', 'pi.supplier_invoice_number', 'pi.invoice_date', 'pi.due_date', 'pi.created_at', 'po.supplier_id', 'pi.grand_total', 'pi.total_currency'])
      .where('pi.status', '=', 'posted')
      .where('pi.grand_total', 'is not', null);
    if (ids) invoices = invoices.where('po.supplier_id', 'in', ids);
    for (const invoice of await invoices.execute()) {
      const total = Money.fromMinorUnits(BigInt(invoice.grand_total!), invoice.total_currency!);
      const date = invoice.invoice_date ?? localIsoDate(invoice.created_at);
      const termDays = terms.get(invoice.supplier_id);
      entries.push({
        partyId: invoice.supplier_id,
        currency: total.currency,
        date,
        kind: 'purchase_invoice',
        documentId: invoice.id,
        number: invoice.invoice_number,
        reference: invoice.supplier_invoice_number,
        amountMinor: total.toMinorUnits(),
        dueDate: invoice.due_date ?? (termDays ? addDays(date, termDays) : null),
        sequence: invoice.created_at.toISOString(),
      });
    }

    // Debit notes (purchase returns of invoiced goods) — the supplier owes us back (عليه).
    let debitNotes = db
      .selectFrom('purchase_debit_notes as dn')
      .innerJoin('purchase_returns as pr', 'pr.id', 'dn.purchase_return_id')
      .select(['dn.id', 'dn.debit_note_number', 'dn.supplier_id', 'dn.debit_note_date', 'dn.currency', 'dn.created_at', 'pr.return_number', 'dn.grand_total'])
      .where('dn.grand_total', 'is not', null);
    if (ids) debitNotes = debitNotes.where('dn.supplier_id', 'in', ids);
    for (const note of await debitNotes.execute()) {
      entries.push({
        partyId: note.supplier_id,
        currency: note.currency,
        date: note.debit_note_date,
        kind: 'purchase_debit_note',
        documentId: note.id,
        number: note.debit_note_number,
        reference: note.return_number,
        amountMinor: -BigInt(note.grand_total!),
        dueDate: null,
        sequence: note.created_at.toISOString(),
      });
    }

    // Financial debit notes (migration 0143): what we owe drops from the note date; a voided note
    // brings it back on its void date.
    let notes = db
      .selectFrom('financial_debit_notes')
      .select(['id', 'note_number', 'supplier_id', 'note_date', 'reference', 'total_amount', 'currency', 'status', 'void_date', 'void_reason', 'created_at'])
      .where('status', 'in', ['posted', 'voided']);
    if (ids) notes = notes.where('supplier_id', 'in', ids);
    for (const note of await notes.execute()) {
      const noteDate = toIsoDay(note.note_date);
      entries.push({
        partyId: note.supplier_id,
        currency: note.currency,
        date: noteDate,
        kind: 'financial_debit_note',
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
          partyId: note.supplier_id,
          currency: note.currency,
          date: voidDate,
          kind: 'financial_debit_note_void',
          documentId: note.id,
          number: note.note_number,
          reference: note.void_reason,
          amountMinor: BigInt(note.total_amount),
          dueDate: null,
          sequence: `${voidDate}T23:59:59`,
        });
      }
    }

    let payments = db
      .selectFrom('supplier_payments')
      .select(['id', 'payment_number', 'supplier_id', 'payment_date', 'reference_number', 'amount_amount', 'amount_currency', 'created_at', 'status', 'void_date', 'void_reason', 'settlement_discount_amount', 'cheque_number', 'cheque_status_date'])
      .where('status', 'in', ['posted', 'voided', 'bounced']);
    if (ids) payments = payments.where('supplier_id', 'in', ids);
    for (const payment of await payments.execute()) {
      entries.push({
        partyId: payment.supplier_id,
        currency: payment.amount_currency,
        date: payment.payment_date ?? localIsoDate(payment.created_at),
        kind: 'supplier_payment',
        documentId: payment.id,
        number: payment.payment_number,
        reference: payment.reference_number,
        amountMinor: -BigInt(payment.amount_amount),
        dueDate: null,
        sequence: payment.created_at.toISOString(),
      });
      // Early-payment discount the supplier gave with the payment (migration 0151): settles like cash, no money moved.
      const discount = BigInt(payment.settlement_discount_amount ?? '0');
      if (discount !== 0n) {
        entries.push({
          partyId: payment.supplier_id,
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
      // Our cheque bounced (migration 0156, gap #46): the payment stays on the statement; we owe the amount (and its
      // discount) again from the bounce date.
      if (payment.status === 'bounced') {
        const bounceDate = toIsoDay(payment.cheque_status_date ?? payment.created_at);
        entries.push({
          partyId: payment.supplier_id,
          currency: payment.amount_currency,
          date: bounceDate,
          kind: 'issued_cheque_bounced',
          documentId: payment.id,
          number: payment.payment_number,
          reference: payment.cheque_number,
          amountMinor: BigInt(payment.amount_amount) + discount,
          dueDate: null,
          sequence: `${bounceDate}T23:59:59`,
        });
      }
      // A voided payment (migration 0141) stays on the statement; we owe the amount (and its discount) again from the void date.
      if (payment.status === 'voided') {
        const voidDate = toIsoDay(payment.void_date ?? payment.created_at);
        entries.push({
          partyId: payment.supplier_id,
          currency: payment.amount_currency,
          date: voidDate,
          kind: 'supplier_payment_void',
          documentId: payment.id,
          number: payment.payment_number,
          reference: payment.void_reason,
          amountMinor: BigInt(payment.amount_amount) + discount,
          dueDate: null,
          sequence: `${voidDate}T23:59:59`,
        });
      }
    }

    // Manual journal lines naming this supplier (migration 0132).
    entries.push(...(await journalPartyEntries(db, 'supplier', supplierId)));

    return entries;
  }
}

function toParty(row: { id: string; name: string; code: string; phone: string | null; default_currency: string; is_active: boolean }): PartyInfo {
  return { id: row.id, name: row.name, code: row.code, phone: row.phone, defaultCurrency: row.default_currency, isActive: row.is_active };
}
