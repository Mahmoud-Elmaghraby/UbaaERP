import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Kysely, Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type {
  FinancialDebitNoteAllocationsTable,
  FinancialDebitNoteLinesTable,
  FinancialDebitNotesTable,
  TenantDatabase,
} from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { computeDocumentTaxes, parseSnapshot, toSnapshot } from '../../../../shared/taxes/document-taxes';
import { assertDocumentDate, toIsoDay } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { entityNotFound, statusChanged } from '../../../../shared/errors/entity-errors';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { BusinessRuleError } from '../errors';
import { readPurchaseInvoiceBalances } from './purchase-invoice-balances';

export type FinancialNoteReason = 'discount' | 'price_difference' | 'damaged_goods' | 'write_off' | 'other';
export type FinancialDebitNoteStatus = 'draft' | 'posted' | 'cancelled' | 'voided';

export interface FinancialDebitNoteLine {
  id: string;
  lineOrder: number;
  description: string;
  productVariantId: string | null;
  costCenterId: string | null;
  amount: Money;
  netAmount: Money;
  taxes: ReturnType<typeof parseSnapshot>;
}

export interface FinancialDebitNoteAllocation {
  id: string;
  purchaseInvoiceId: string;
  invoiceNumber: string | null;
  amount: Money;
  createdAt: Date;
}

export interface FinancialDebitNote {
  id: string;
  noteNumber: string;
  supplierId: string;
  supplierName: string | null;
  branchId: string | null;
  status: FinancialDebitNoteStatus;
  noteDate: string;
  reason: FinancialNoteReason;
  purchaseInvoiceId: string | null;
  currency: string;
  pricesIncludeTax: boolean;
  reference: string | null;
  notes: string | null;
  netAmount: Money;
  tableTaxAmount: Money;
  vatAmount: Money;
  withholdingAmount: Money;
  totalAmount: Money;
  allocatedAmount: Money;
  unallocatedAmount: Money;
  voided: { date: string; reason: string; at: Date | null; by: string | null } | null;
  postedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FinancialDebitNoteWithDetails extends FinancialDebitNote {
  lines: FinancialDebitNoteLine[];
  allocations: FinancialDebitNoteAllocation[];
}

export interface CreateFinancialDebitNoteInput {
  supplierId: string;
  noteDate?: string | null;
  reason: FinancialNoteReason;
  purchaseInvoiceId?: string | null;
  pricesIncludeTax?: boolean;
  reference?: string | null;
  notes?: string | null;
  lines: { description: string; productVariantId?: string | null; costCenterId?: string | null; amount: Money; taxRuleIds?: string[] }[];
}

export const FINANCIAL_DEBIT_NOTE_POSTED = 'purchases.financial_debit_note.posted';
export const FINANCIAL_DEBIT_NOTE_VOIDED = 'purchases.financial_debit_note.voided';

/**
 * إشعار مدين مالي (gap #70, migration 0143 — the purchases mirror of 0142) — credit from a supplier with no goods returned.
 *
 *  - create(): a draft with its lines and taxes computed (an item's VAT rule, else the linked
 *    invoice's taxes, unless the line names its own rules; [] = no tax). Numbered at once.
 *  - post(): the one-way door — 'purchases.financial_debit_note.posted' goes to the Outbox in the same
 *    transaction (CLAUDE.md §2.7) and the note settles its linked invoice, up to what is still open
 *    on it. The rest stays as credit with the supplier (allocate() later).
 *  - allocate(): applies the unallocated remainder to more posted invoices of the supplier.
 *  - void(): a posted note is corrected by voiding it — a mirror entry on the void date (0141's
 *    pattern), its allocations stop counting so the invoices are open again.
 *
 * What a note settles counts as paid in readPurchaseInvoiceBalances, so a supplier payment can
 * never pay what a note already credited.
 */
@Injectable()
export class FinancialDebitNotesService {
  constructor(
    private readonly numberingSequences: NumberingSequencesService,
    private readonly outboxWriter: OutboxWriterService,
  ) {}

  async list(
    db: Kysely<TenantDatabase>,
    filters: { supplierId?: string; status?: string; purchaseInvoiceId?: string } = {},
  ): Promise<FinancialDebitNote[]> {
    let query = db
      .selectFrom('financial_debit_notes as n')
      .leftJoin('suppliers as c', 'c.id', 'n.supplier_id')
      .selectAll('n')
      .select('c.name as supplier_name');
    if (filters.supplierId) query = query.where('n.supplier_id', '=', filters.supplierId);
    if (filters.status) query = query.where('n.status', '=', filters.status);
    if (filters.purchaseInvoiceId) {
      const invoiceId = filters.purchaseInvoiceId;
      query = query.where((eb) =>
        eb.or([
          eb('n.purchase_invoice_id', '=', invoiceId),
          eb.exists(
            eb
              .selectFrom('financial_debit_note_allocations as a')
              .select('a.id')
              .whereRef('a.financial_debit_note_id', '=', 'n.id')
              .where('a.purchase_invoice_id', '=', invoiceId),
          ),
        ]),
      );
    }
    // No cap (gap #59): the screens page the merged debit-note list (PurchaseInvoiceRegisterService); this plain
    // list is for one supplier / invoice.
    const rows = await query.orderBy('n.created_at', 'desc').execute();
    const allocated = await this.allocatedByNote(db, rows.map((r) => r.id));
    return rows.map((row) => toDomain(row, row.supplier_name, allocated.get(row.id) ?? 0n));
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<FinancialDebitNoteWithDetails> {
    const row = await db
      .selectFrom('financial_debit_notes as n')
      .leftJoin('suppliers as c', 'c.id', 'n.supplier_id')
      .selectAll('n')
      .select('c.name as supplier_name')
      .where('n.id', '=', id)
      .executeTakeFirst();
    if (!row) throw entityNotFound('FINANCIAL_DEBIT_NOTE', id);
    const lines = await db
      .selectFrom('financial_debit_note_lines')
      .selectAll()
      .where('financial_debit_note_id', '=', id)
      .orderBy('line_order')
      .execute();
    const allocations = await db
      .selectFrom('financial_debit_note_allocations as a')
      .leftJoin('purchase_invoices as si', 'si.id', 'a.purchase_invoice_id')
      .selectAll('a')
      .select('si.invoice_number')
      .where('a.financial_debit_note_id', '=', id)
      .orderBy('a.created_at')
      .execute();
    const allocatedMinor = allocations.reduce((sum, a) => sum + BigInt(a.amount), 0n);
    return {
      ...toDomain(row, row.supplier_name, allocatedMinor),
      lines: lines.map((line) => lineToDomain(line, row.currency)),
      allocations: allocations.map((a) => allocationToDomain(a, a.invoice_number ?? null, row.currency)),
    };
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: CreateFinancialDebitNoteInput,
    ctx: { actorUserId: string | null },
  ): Promise<FinancialDebitNoteWithDetails> {
    const supplier = await db.selectFrom('suppliers').select(['id']).where('id', '=', input.supplierId).executeTakeFirst();
    if (!supplier) throw entityNotFound('SUPPLIER', input.supplierId);

    const tenant = await db.selectFrom('tenant_settings').select('currency_code').limit(1).executeTakeFirst();
    let currency = tenant?.currency_code ?? 'EGP';
    let branchHint: string | null = null;
    let invoiceTaxRules: string[] = [];
    if (input.purchaseInvoiceId) {
      const invoice = await this.invoiceOf(db, input.purchaseInvoiceId, input.supplierId);
      currency = invoice.currency;
      branchHint = invoice.branchId;
      invoiceTaxRules = await this.invoiceTaxRules(db, input.purchaseInvoiceId);
    }
    for (const line of input.lines) {
      if (line.amount.currency !== currency) {
        throw new BusinessRuleError(`Line amounts must be in ${currency}.`, {
          code: 'FINANCIAL_DEBIT_NOTE.CURRENCY_MISMATCH',
          params: { currency, lineCurrency: line.amount.currency },
        });
      }
    }

    const computed = await computeDocumentTaxes(db, {
      scope: 'purchases',
      pricesIncludeTax: input.pricesIncludeTax ?? false,
      lines: input.lines.map((line) => ({
        productVariantId: line.productVariantId ?? '',
        amountMinor: line.amount.toMinorUnits(),
        // An item takes its own VAT rule (defaults); a free-text line takes the invoice's taxes.
        taxRuleIds: line.taxRuleIds ?? (line.productVariantId ? undefined : invoiceTaxRules),
      })),
    });
    const totals = computed.reduce(
      (sum, line) => ({
        net: sum.net + line.net,
        vat: sum.vat + line.vat,
        table: sum.table + line.table,
        withholding: sum.withholding + line.withholding,
        total: sum.total + line.total,
      }),
      { net: 0n, vat: 0n, table: 0n, withholding: 0n, total: 0n },
    );
    if (totals.total <= 0n) {
      throw new BusinessRuleError('The credit note total must be above zero.', { code: 'FINANCIAL_DEBIT_NOTE.TOTAL_NOT_POSITIVE' });
    }

    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      const branchId = await resolveBranchId(trx, { branchId: branchHint });
      const number = await this.numberingSequences.allocateNext(trx, 'financial_debit_note');
      await trx
        .insertInto('financial_debit_notes')
        .values({
          id,
          note_number: number.formatted,
          supplier_id: input.supplierId,
          branch_id: branchId,
          note_date: input.noteDate ? toIsoDay(input.noteDate) : localIsoDate(),
          reason: input.reason,
          purchase_invoice_id: input.purchaseInvoiceId ?? null,
          currency,
          prices_include_tax: input.pricesIncludeTax ?? false,
          net_amount: totals.net.toString(),
          vat_amount: totals.vat.toString(),
          table_tax_amount: totals.table.toString(),
          withholding_amount: totals.withholding.toString(),
          total_amount: totals.total.toString(),
          reference: input.reference?.trim() || null,
          notes: input.notes?.trim() || null,
          created_by_user_id: ctx.actorUserId,
        })
        .execute();
      await trx
        .insertInto('financial_debit_note_lines')
        .values(
          input.lines.map((line, index) => ({
            id: randomUUID(),
            financial_debit_note_id: id,
            line_order: index + 1,
            description: line.description.trim(),
            product_variant_id: line.productVariantId ?? null,
            cost_center_id: line.costCenterId ?? null,
            amount: line.amount.toMinorUnits().toString(),
            net_amount: computed[index]!.net.toString(),
            taxes: JSON.stringify(toSnapshot(computed[index]!.taxes)),
          })),
        )
        .execute();
    });
    return this.getById(db, id);
  }

  async post(
    db: Kysely<TenantDatabase>,
    id: string,
    ctx: { schema: string; actorUserId: string | null },
  ): Promise<FinancialDebitNoteWithDetails> {
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'financial_debit_notes', [id]);
      const note = await this.getById(trx, id);
      if (note.status !== 'draft') {
        throw new BusinessRuleError(`Only a draft credit note can be posted (status "${note.status}").`, {
          code: 'FINANCIAL_DEBIT_NOTE.NOT_POSTABLE',
          params: { number: note.noteNumber, status: note.status },
        });
      }
      await assertDocumentDate(trx, note.noteDate, { future: true });

      // Settle the invoice it was raised for, up to what is still open on it.
      if (note.purchaseInvoiceId) {
        await lockRowsForUpdate(trx, 'purchase_invoices', [note.purchaseInvoiceId]);
        await this.invoiceOf(trx, note.purchaseInvoiceId, note.supplierId);
        const open = await this.invoiceOutstanding(trx, note.purchaseInvoiceId);
        const amount = open < note.totalAmount.toMinorUnits() ? open : note.totalAmount.toMinorUnits();
        if (amount > 0n) await this.insertAllocation(trx, id, note.purchaseInvoiceId, amount);
      }

      const updated = await trx
        .updateTable('financial_debit_notes')
        .set({ status: 'posted', posted_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'draft')
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) !== 1) throw statusChanged('FINANCIAL_DEBIT_NOTE', id);

      const money = (value: Money) => ({ amountMinorUnits: value.toMinorUnits().toString(), currency: value.currency });
      await this.outboxWriter.write(trx, FINANCIAL_DEBIT_NOTE_POSTED, {
        schema: ctx.schema,
        entityType: 'financial_debit_note',
        entityId: id,
        action: 'posted',
        actorUserId: ctx.actorUserId,
        occurredAt: new Date(),
        metadata: {
          noteNumber: note.noteNumber,
          noteDate: note.noteDate,
          supplierId: note.supplierId,
          reason: note.reason,
          currency: note.currency,
          netAmount: money(note.netAmount),
          vatAmount: money(note.vatAmount),
          tableTaxAmount: money(note.tableTaxAmount),
          withholdingAmount: money(note.withholdingAmount),
          totalAmount: money(note.totalAmount),
          lines: note.lines.map((line) => ({ netAmount: money(line.netAmount), costCenterId: line.costCenterId })),
        },
      });
    });
    return this.getById(db, id);
  }

  async allocate(
    db: Kysely<TenantDatabase>,
    id: string,
    allocations: { purchaseInvoiceId: string; amount: Money }[],
  ): Promise<FinancialDebitNoteWithDetails> {
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'financial_debit_notes', [id]);
      await lockRowsForUpdate(trx, 'purchase_invoices', allocations.map((a) => a.purchaseInvoiceId));
      const note = await this.getById(trx, id);
      if (note.status !== 'posted') {
        throw new BusinessRuleError(`Only a posted credit note can be allocated (status "${note.status}").`, {
          code: 'FINANCIAL_DEBIT_NOTE.NOT_ALLOCATABLE',
          params: { number: note.noteNumber, status: note.status },
        });
      }
      let requested = 0n;
      const byInvoice = new Map<string, bigint>();
      for (const allocation of allocations) {
        if (allocation.amount.currency !== note.currency) {
          throw new BusinessRuleError(`Allocations must be in ${note.currency}.`, {
            code: 'FINANCIAL_DEBIT_NOTE.CURRENCY_MISMATCH',
            params: { currency: note.currency, lineCurrency: allocation.amount.currency },
          });
        }
        const minor = allocation.amount.toMinorUnits();
        requested += minor;
        byInvoice.set(allocation.purchaseInvoiceId, (byInvoice.get(allocation.purchaseInvoiceId) ?? 0n) + minor);
      }
      if (requested > note.unallocatedAmount.toMinorUnits()) {
        throw new BusinessRuleError('The allocations are more than what is left on the credit note.', {
          code: 'FINANCIAL_DEBIT_NOTE.ALLOCATION_EXCEEDS_AVAILABLE',
          params: { requested: formatMinor(requested), available: formatMinor(note.unallocatedAmount.toMinorUnits()) },
        });
      }
      for (const [invoiceId, amount] of byInvoice) {
        const invoice = await this.invoiceOf(trx, invoiceId, note.supplierId);
        if (invoice.currency !== note.currency) {
          throw new BusinessRuleError(`Invoice ${invoice.number} is in ${invoice.currency}.`, {
            code: 'FINANCIAL_DEBIT_NOTE.CURRENCY_MISMATCH',
            params: { currency: note.currency, lineCurrency: invoice.currency },
          });
        }
        const open = await this.invoiceOutstanding(trx, invoiceId);
        if (amount > open) {
          throw new BusinessRuleError(`Only ${formatMinor(open)} is still open on invoice ${invoice.number}.`, {
            code: 'FINANCIAL_DEBIT_NOTE.ALLOCATION_EXCEEDS_OUTSTANDING',
            params: { invoice: invoice.number, outstanding: formatMinor(open), requested: formatMinor(amount) },
          });
        }
        await this.insertAllocation(trx, id, invoiceId, amount);
      }
    });
    return this.getById(db, id);
  }

  /** Voids a POSTED note: a mirror entry on the void date; its allocations stop counting. */
  async void(
    db: Kysely<TenantDatabase>,
    id: string,
    input: { reason: string; date?: string | null },
    ctx: { schema: string; actorUserId: string | null },
  ): Promise<FinancialDebitNoteWithDetails> {
    const reason = input.reason.trim();
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'financial_debit_notes', [id]);
      const note = await this.getById(trx, id);
      if (note.status !== 'posted') {
        throw new BusinessRuleError(`Only a posted credit note can be voided (status "${note.status}").`, {
          code: 'FINANCIAL_DEBIT_NOTE.NOT_VOIDABLE',
          params: { number: note.noteNumber, status: note.status },
        });
      }
      const voidDate = input.date ? toIsoDay(input.date) : localIsoDate();
      if (voidDate < note.noteDate) {
        throw new BusinessRuleError(`The void date ${voidDate} is before the note date ${note.noteDate}.`, {
          code: 'FINANCIAL_DEBIT_NOTE.VOID_BEFORE_NOTE',
          params: { date: voidDate, noteDate: note.noteDate },
        });
      }
      await assertDocumentDate(trx, voidDate, { future: true });
      const updated = await trx
        .updateTable('financial_debit_notes')
        .set({ status: 'voided', void_date: voidDate, void_reason: reason, voided_at: new Date(), voided_by: ctx.actorUserId, updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'posted')
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) !== 1) throw statusChanged('FINANCIAL_DEBIT_NOTE', id);
      await this.outboxWriter.write(trx, FINANCIAL_DEBIT_NOTE_VOIDED, {
        schema: ctx.schema,
        entityType: 'financial_debit_note',
        entityId: id,
        action: 'voided',
        actorUserId: ctx.actorUserId,
        occurredAt: new Date(),
        metadata: { noteNumber: note.noteNumber, supplierId: note.supplierId, voidDate, reason },
      });
    });
    return this.getById(db, id);
  }

  async cancel(db: Kysely<TenantDatabase>, id: string): Promise<FinancialDebitNoteWithDetails> {
    const updated = await db
      .updateTable('financial_debit_notes')
      .set({ status: 'cancelled', updated_at: new Date() })
      .where('id', '=', id)
      .where('status', '=', 'draft')
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) !== 1) {
      const note = await this.getById(db, id);
      throw new BusinessRuleError(`Only a draft credit note can be cancelled (status "${note.status}").`, {
        code: 'FINANCIAL_DEBIT_NOTE.NOT_CANCELLABLE',
        params: { number: note.noteNumber, status: note.status },
      });
    }
    return this.getById(db, id);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const deleted = await db
      .deleteFrom('financial_debit_notes')
      .where('id', '=', id)
      .where('status', 'in', ['draft', 'cancelled'])
      .executeTakeFirst();
    if (Number(deleted.numDeletedRows) !== 1) {
      const note = await this.getById(db, id);
      throw new BusinessRuleError(`Credit note ${note.noteNumber} is "${note.status}" and cannot be deleted.`, {
        code: 'FINANCIAL_DEBIT_NOTE.NOT_DELETABLE',
        params: { number: note.noteNumber, status: note.status },
      });
    }
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /** A posted purchase invoice of this supplier: its number, currency and branch. */
  private async invoiceOf(
    db: Kysely<TenantDatabase>,
    invoiceId: string,
    supplierId: string,
  ): Promise<{ number: string; currency: string; branchId: string | null }> {
    const invoice = await db
      .selectFrom('purchase_invoices as pi')
      .innerJoin('purchase_orders as po', 'po.id', 'pi.purchase_order_id')
      .select(['pi.invoice_number', 'pi.status', 'pi.branch_id', 'pi.purchase_order_id', 'po.supplier_id'])
      .where('pi.id', '=', invoiceId)
      .executeTakeFirst();
    if (!invoice) throw entityNotFound('PURCHASE_INVOICE', invoiceId);
    if (invoice.status !== 'posted') {
      throw new BusinessRuleError(`Invoice ${invoice.invoice_number} is not posted.`, {
        code: 'FINANCIAL_DEBIT_NOTE.INVOICE_NOT_POSTED',
        params: { invoice: invoice.invoice_number, status: invoice.status },
      });
    }
    if (invoice.supplier_id !== supplierId) {
      throw new BusinessRuleError(`Invoice ${invoice.invoice_number} belongs to another supplier.`, {
        code: 'FINANCIAL_DEBIT_NOTE.INVOICE_SUPPLIER_MISMATCH',
        params: { invoice: invoice.invoice_number },
      });
    }
    const balance = (await readPurchaseInvoiceBalances(db, [invoice.purchase_order_id])).get(invoiceId);
    return { number: invoice.invoice_number, currency: balance?.total.currency ?? 'EGP', branchId: invoice.branch_id };
  }

  /** What is still owed on the invoice after payments, return debit notes and posted financial notes. */
  private async invoiceOutstanding(db: Kysely<TenantDatabase>, invoiceId: string): Promise<bigint> {
    const row = await db.selectFrom('purchase_invoices').select('purchase_order_id').where('id', '=', invoiceId).executeTakeFirst();
    if (!row) return 0n;
    return (await readPurchaseInvoiceBalances(db, [row.purchase_order_id])).get(invoiceId)?.outstanding.toMinorUnits() ?? 0n;
  }

  /** The tax rules on the invoice's lines (one of each kind), the default for a free-text line. */
  private async invoiceTaxRules(db: Kysely<TenantDatabase>, invoiceId: string): Promise<string[]> {
    const lines = await db.selectFrom('purchase_invoice_lines').select('taxes').where('purchase_invoice_id', '=', invoiceId).execute();
    const byKind = new Map<string, string>();
    for (const line of lines) for (const tax of parseSnapshot(line.taxes)) if (!byKind.has(tax.kind)) byKind.set(tax.kind, tax.taxRuleId);
    return [...byKind.values()];
  }

  private async insertAllocation(db: Kysely<TenantDatabase>, noteId: string, invoiceId: string, amount: bigint): Promise<void> {
    await db
      .insertInto('financial_debit_note_allocations')
      .values({ id: randomUUID(), financial_debit_note_id: noteId, purchase_invoice_id: invoiceId, amount: amount.toString() })
      .execute();
  }

  private async allocatedByNote(db: Kysely<TenantDatabase>, ids: string[]): Promise<Map<string, bigint>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .selectFrom('financial_debit_note_allocations')
      .select(['financial_debit_note_id', (eb) => eb.fn.sum<string>('amount').as('total')])
      .where('financial_debit_note_id', 'in', ids)
      .groupBy('financial_debit_note_id')
      .execute();
    return new Map(rows.map((r) => [r.financial_debit_note_id, BigInt(String(r.total).split('.')[0]!)]));
  }
}

function toDomain(row: Selectable<FinancialDebitNotesTable>, supplierName: string | null, allocatedMinor: bigint): FinancialDebitNote {
  const m = (value: string | bigint) => Money.fromMinorUnits(BigInt(value), row.currency);
  const total = BigInt(row.total_amount);
  // A voided note settles nothing any more.
  const allocated = row.status === 'posted' ? allocatedMinor : 0n;
  return {
    id: row.id,
    noteNumber: row.note_number,
    supplierId: row.supplier_id,
    supplierName,
    branchId: row.branch_id,
    status: row.status as FinancialDebitNoteStatus,
    noteDate: toIsoDay(row.note_date),
    reason: row.reason as FinancialNoteReason,
    purchaseInvoiceId: row.purchase_invoice_id,
    currency: row.currency,
    pricesIncludeTax: row.prices_include_tax,
    reference: row.reference,
    notes: row.notes,
    netAmount: m(row.net_amount),
    tableTaxAmount: m(row.table_tax_amount),
    vatAmount: m(row.vat_amount),
    withholdingAmount: m(row.withholding_amount),
    totalAmount: m(total),
    allocatedAmount: m(allocated),
    unallocatedAmount: m(row.status === 'posted' ? total - allocated : 0n),
    voided: row.void_date
      ? { date: toIsoDay(row.void_date), reason: row.void_reason ?? '', at: row.voided_at, by: row.voided_by }
      : null,
    postedAt: row.posted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function lineToDomain(row: Selectable<FinancialDebitNoteLinesTable>, currency: string): FinancialDebitNoteLine {
  return {
    id: row.id,
    lineOrder: row.line_order,
    description: row.description,
    productVariantId: row.product_variant_id,
    costCenterId: row.cost_center_id,
    amount: Money.fromMinorUnits(BigInt(row.amount), currency),
    netAmount: Money.fromMinorUnits(BigInt(row.net_amount), currency),
    taxes: parseSnapshot(row.taxes),
  };
}

function allocationToDomain(
  row: Selectable<FinancialDebitNoteAllocationsTable>,
  invoiceNumber: string | null,
  currency: string,
): FinancialDebitNoteAllocation {
  return {
    id: row.id,
    purchaseInvoiceId: row.purchase_invoice_id,
    invoiceNumber,
    amount: Money.fromMinorUnits(BigInt(row.amount), currency),
    createdAt: row.created_at,
  };
}

function formatMinor(value: bigint): string {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}
