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
import { calculatePurchaseInvoiceTotal } from '../../domain/purchase-invoice.entity';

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

  async listEntries(db: Kysely<TenantDatabase>, supplierId: string | null): Promise<PartyLedgerSourceEntry[]> {
    const entries: PartyLedgerSourceEntry[] = [];

    let suppliers = db
      .selectFrom('suppliers')
      .select(['id', 'opening_balance_amount', 'opening_balance_currency', 'opening_balance_date', 'default_currency', 'payment_terms_days']);
    if (supplierId) suppliers = suppliers.where('id', '=', supplierId);
    const supplierRows = await suppliers.execute();
    const terms = new Map(supplierRows.map((s) => [s.id, s.payment_terms_days]));
    for (const s of supplierRows) {
      const opening = openingBalanceEntry(BigInt(s.opening_balance_amount), s.opening_balance_date);
      if (opening) entries.push({ ...opening, partyId: s.id, currency: s.opening_balance_currency ?? s.default_currency });
    }

    let invoices = db
      .selectFrom('purchase_invoices as pi')
      .innerJoin('purchase_orders as po', 'po.id', 'pi.purchase_order_id')
      .select(['pi.id', 'pi.invoice_number', 'pi.supplier_invoice_number', 'pi.invoice_date', 'pi.due_date', 'pi.created_at', 'po.supplier_id'])
      .where('pi.status', '=', 'posted');
    if (supplierId) invoices = invoices.where('po.supplier_id', '=', supplierId);
    const invoiceRows = await invoices.execute();
    if (invoiceRows.length > 0) {
      const lines = await db
        .selectFrom('purchase_invoice_lines')
        .select(['purchase_invoice_id', 'unit_price_amount', 'unit_price_currency', 'quantity_invoiced', 'net_amount', 'taxes'])
        .where('purchase_invoice_id', 'in', invoiceRows.map((i) => i.id))
        .execute();
      const byInvoice = new Map<string, typeof lines>();
      for (const line of lines) {
        const list = byInvoice.get(line.purchase_invoice_id) ?? [];
        list.push(line);
        byInvoice.set(line.purchase_invoice_id, list);
      }
      for (const invoice of invoiceRows) {
        const invoiceLines = byInvoice.get(invoice.id);
        if (!invoiceLines?.length) continue;
        const total = calculatePurchaseInvoiceTotal(
          invoiceLines.map((row) => {
            const unitPrice = Money.fromMinorUnits(BigInt(row.unit_price_amount), row.unit_price_currency);
            return {
              // Lines before migration 0092: no stored net → price × quantity.
              netAmount:
                row.net_amount !== null
                  ? Money.fromMinorUnits(BigInt(row.net_amount), row.unit_price_currency)
                  : unitPrice.multiplyByQuantity(Number(row.quantity_invoiced)),
              taxes: parseSnapshot(row.taxes),
            };
          }),
        );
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
    }

    // Debit notes (purchase returns of invoiced goods) — the supplier owes us back (عليه).
    let debitNotes = db
      .selectFrom('purchase_debit_notes as dn')
      .innerJoin('purchase_returns as pr', 'pr.id', 'dn.purchase_return_id')
      .select(['dn.id', 'dn.debit_note_number', 'dn.supplier_id', 'dn.debit_note_date', 'dn.currency', 'dn.created_at', 'pr.return_number']);
    if (supplierId) debitNotes = debitNotes.where('dn.supplier_id', '=', supplierId);
    const debitNoteRows = await debitNotes.execute();
    if (debitNoteRows.length > 0) {
      const noteLines = await db
        .selectFrom('purchase_debit_note_lines')
        .select(['purchase_debit_note_id', 'net_amount', 'taxes'])
        .where('purchase_debit_note_id', 'in', debitNoteRows.map((n) => n.id))
        .execute();
      for (const note of debitNoteRows) {
        const own = noteLines.filter((line) => line.purchase_debit_note_id === note.id);
        if (own.length === 0) continue;
        const total = calculatePurchaseInvoiceTotal(
          own.map((line) => ({ netAmount: Money.fromMinorUnits(BigInt(line.net_amount), note.currency), taxes: parseSnapshot(line.taxes) })),
        );
        entries.push({
          partyId: note.supplier_id,
          currency: note.currency,
          date: note.debit_note_date,
          kind: 'purchase_debit_note',
          documentId: note.id,
          number: note.debit_note_number,
          reference: note.return_number,
          amountMinor: -total.toMinorUnits(),
          dueDate: null,
          sequence: note.created_at.toISOString(),
        });
      }
    }

    // Financial debit notes (migration 0143): what we owe drops from the note date; a voided note
    // brings it back on its void date.
    let notes = db
      .selectFrom('financial_debit_notes')
      .select(['id', 'note_number', 'supplier_id', 'note_date', 'reference', 'total_amount', 'currency', 'status', 'void_date', 'void_reason', 'created_at'])
      .where('status', 'in', ['posted', 'voided']);
    if (supplierId) notes = notes.where('supplier_id', '=', supplierId);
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
      .select(['id', 'payment_number', 'supplier_id', 'payment_date', 'reference_number', 'amount_amount', 'amount_currency', 'created_at', 'status', 'void_date', 'void_reason'])
      .where('status', 'in', ['posted', 'voided']);
    if (supplierId) payments = payments.where('supplier_id', '=', supplierId);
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
      // A voided payment (migration 0141) stays on the statement; we owe the amount again from the void date.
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
          amountMinor: BigInt(payment.amount_amount),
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
