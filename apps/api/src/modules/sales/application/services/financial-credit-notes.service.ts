import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Kysely, Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type {
  FinancialCreditNoteAllocationsTable,
  FinancialCreditNoteLinesTable,
  FinancialCreditNotesTable,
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
import { calculateSalesInvoiceTotal } from '../../domain/sales-invoice.entity';
import { SALES_INVOICE_LINE_REPOSITORY, type SalesInvoiceLineRepository } from '../ports/sales-invoice-line.repository';
import { PAYMENT_ALLOCATION_REPOSITORY, type PaymentAllocationRepository } from '../ports/payment-allocation.repository';

export type FinancialNoteReason = 'discount' | 'price_difference' | 'damaged_goods' | 'write_off' | 'other';
export type FinancialCreditNoteStatus = 'draft' | 'posted' | 'cancelled' | 'voided';

export interface FinancialCreditNoteLine {
  id: string;
  lineOrder: number;
  description: string;
  productVariantId: string | null;
  costCenterId: string | null;
  amount: Money;
  netAmount: Money;
  taxes: ReturnType<typeof parseSnapshot>;
}

export interface FinancialCreditNoteAllocation {
  id: string;
  salesInvoiceId: string;
  invoiceNumber: string | null;
  amount: Money;
  createdAt: Date;
}

export interface FinancialCreditNote {
  id: string;
  noteNumber: string;
  customerId: string;
  customerName: string | null;
  branchId: string | null;
  status: FinancialCreditNoteStatus;
  noteDate: string;
  reason: FinancialNoteReason;
  salesInvoiceId: string | null;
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

export interface FinancialCreditNoteWithDetails extends FinancialCreditNote {
  lines: FinancialCreditNoteLine[];
  allocations: FinancialCreditNoteAllocation[];
}

export interface CreateFinancialCreditNoteInput {
  customerId: string;
  noteDate?: string | null;
  reason: FinancialNoteReason;
  salesInvoiceId?: string | null;
  pricesIncludeTax?: boolean;
  reference?: string | null;
  notes?: string | null;
  lines: { description: string; productVariantId?: string | null; costCenterId?: string | null; amount: Money; taxRuleIds?: string[] }[];
}

export const FINANCIAL_CREDIT_NOTE_POSTED = 'sales.financial_credit_note.posted';
export const FINANCIAL_CREDIT_NOTE_VOIDED = 'sales.financial_credit_note.voided';

/**
 * إشعار دائن مالي (gaps #86 / #70, migration 0142) — credit to a customer with no goods returned.
 *
 *  - create(): a draft with its lines and taxes computed (an item's VAT rule, else the linked
 *    invoice's taxes, unless the line names its own rules; [] = no tax). Numbered at once.
 *  - post(): the one-way door — 'sales.financial_credit_note.posted' goes to the Outbox in the same
 *    transaction (CLAUDE.md §2.7) and the note settles its linked invoice, up to what is still open
 *    on it. The rest stays as the customer's credit (allocate() later, or a refund).
 *  - allocate(): applies the unallocated remainder to more posted invoices of the customer.
 *  - void(): a posted note is corrected by voiding it — a mirror entry on the void date (0141's
 *    pattern), its allocations stop counting so the invoices are open again.
 *
 * What a note settles counts with the receipts on an invoice (PaymentAllocationRepository's
 * settled sum), so a receipt can never collect what a note already credited.
 */
@Injectable()
export class FinancialCreditNotesService {
  constructor(
    @Inject(SALES_INVOICE_LINE_REPOSITORY) private readonly invoiceLines: SalesInvoiceLineRepository,
    @Inject(PAYMENT_ALLOCATION_REPOSITORY) private readonly settlements: PaymentAllocationRepository,
    private readonly numberingSequences: NumberingSequencesService,
    private readonly outboxWriter: OutboxWriterService,
  ) {}

  async list(
    db: Kysely<TenantDatabase>,
    filters: { customerId?: string; status?: string; salesInvoiceId?: string } = {},
  ): Promise<FinancialCreditNote[]> {
    let query = db
      .selectFrom('financial_credit_notes as n')
      .leftJoin('customers as c', 'c.id', 'n.customer_id')
      .selectAll('n')
      .select('c.name as customer_name');
    if (filters.customerId) query = query.where('n.customer_id', '=', filters.customerId);
    if (filters.status) query = query.where('n.status', '=', filters.status);
    if (filters.salesInvoiceId) {
      const invoiceId = filters.salesInvoiceId;
      query = query.where((eb) =>
        eb.or([
          eb('n.sales_invoice_id', '=', invoiceId),
          eb.exists(
            eb
              .selectFrom('financial_credit_note_allocations as a')
              .select('a.id')
              .whereRef('a.financial_credit_note_id', '=', 'n.id')
              .where('a.sales_invoice_id', '=', invoiceId),
          ),
        ]),
      );
    }
    // No cap (gap #59): the screens page the merged credit-note list (SalesRegisterService.creditNotePage); this
    // plain list is for one customer / invoice.
    const rows = await query.orderBy('n.created_at', 'desc').execute();
    const allocated = await this.allocatedByNote(db, rows.map((r) => r.id));
    return rows.map((row) => toDomain(row, row.customer_name, allocated.get(row.id) ?? 0n));
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<FinancialCreditNoteWithDetails> {
    const row = await db
      .selectFrom('financial_credit_notes as n')
      .leftJoin('customers as c', 'c.id', 'n.customer_id')
      .selectAll('n')
      .select('c.name as customer_name')
      .where('n.id', '=', id)
      .executeTakeFirst();
    if (!row) throw entityNotFound('FINANCIAL_CREDIT_NOTE', id);
    const lines = await db
      .selectFrom('financial_credit_note_lines')
      .selectAll()
      .where('financial_credit_note_id', '=', id)
      .orderBy('line_order')
      .execute();
    const allocations = await db
      .selectFrom('financial_credit_note_allocations as a')
      .leftJoin('sales_invoices as si', 'si.id', 'a.sales_invoice_id')
      .selectAll('a')
      .select('si.invoice_number')
      .where('a.financial_credit_note_id', '=', id)
      .orderBy('a.created_at')
      .execute();
    const allocatedMinor = allocations.reduce((sum, a) => sum + BigInt(a.amount), 0n);
    return {
      ...toDomain(row, row.customer_name, allocatedMinor),
      lines: lines.map((line) => lineToDomain(line, row.currency)),
      allocations: allocations.map((a) => allocationToDomain(a, a.invoice_number ?? null, row.currency)),
    };
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: CreateFinancialCreditNoteInput,
    ctx: { actorUserId: string | null },
  ): Promise<FinancialCreditNoteWithDetails> {
    const customer = await db.selectFrom('customers').select(['id', 'is_active']).where('id', '=', input.customerId).executeTakeFirst();
    if (!customer) throw entityNotFound('CUSTOMER', input.customerId);

    const tenant = await db.selectFrom('tenant_settings').select('currency_code').limit(1).executeTakeFirst();
    let currency = tenant?.currency_code ?? 'EGP';
    let branchHint: string | null = null;
    let invoiceTaxRules: string[] = [];
    if (input.salesInvoiceId) {
      const invoice = await this.invoiceOf(db, input.salesInvoiceId, input.customerId);
      currency = invoice.currency;
      branchHint = invoice.branchId;
      invoiceTaxRules = await this.invoiceTaxRules(db, input.salesInvoiceId);
    }
    for (const line of input.lines) {
      if (line.amount.currency !== currency) {
        throw new BusinessRuleError(`Line amounts must be in ${currency}.`, {
          code: 'FINANCIAL_CREDIT_NOTE.CURRENCY_MISMATCH',
          params: { currency, lineCurrency: line.amount.currency },
        });
      }
    }

    const computed = await computeDocumentTaxes(db, {
      scope: 'sales',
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
      throw new BusinessRuleError('The credit note total must be above zero.', { code: 'FINANCIAL_CREDIT_NOTE.TOTAL_NOT_POSITIVE' });
    }

    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      const branchId = await resolveBranchId(trx, { branchId: branchHint });
      const number = await this.numberingSequences.allocateNext(trx, 'financial_credit_note');
      await trx
        .insertInto('financial_credit_notes')
        .values({
          id,
          note_number: number.formatted,
          customer_id: input.customerId,
          branch_id: branchId,
          note_date: input.noteDate ? toIsoDay(input.noteDate) : localIsoDate(),
          reason: input.reason,
          sales_invoice_id: input.salesInvoiceId ?? null,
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
        .insertInto('financial_credit_note_lines')
        .values(
          input.lines.map((line, index) => ({
            id: randomUUID(),
            financial_credit_note_id: id,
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
  ): Promise<FinancialCreditNoteWithDetails> {
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'financial_credit_notes', [id]);
      const note = await this.getById(trx, id);
      if (note.status !== 'draft') {
        throw new BusinessRuleError(`Only a draft credit note can be posted (status "${note.status}").`, {
          code: 'FINANCIAL_CREDIT_NOTE.NOT_POSTABLE',
          params: { number: note.noteNumber, status: note.status },
        });
      }
      await assertDocumentDate(trx, note.noteDate, { future: true });

      // Settle the invoice it was raised for, up to what is still open on it.
      if (note.salesInvoiceId) {
        await lockRowsForUpdate(trx, 'sales_invoices', [note.salesInvoiceId]);
        await this.invoiceOf(trx, note.salesInvoiceId, note.customerId);
        const open = await this.invoiceOutstanding(trx, note.salesInvoiceId);
        const amount = open < note.totalAmount.toMinorUnits() ? open : note.totalAmount.toMinorUnits();
        if (amount > 0n) await this.insertAllocation(trx, id, note.salesInvoiceId, amount);
      }

      const updated = await trx
        .updateTable('financial_credit_notes')
        .set({ status: 'posted', posted_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'draft')
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) !== 1) throw statusChanged('FINANCIAL_CREDIT_NOTE', id);

      const money = (value: Money) => ({ amountMinorUnits: value.toMinorUnits().toString(), currency: value.currency });
      await this.outboxWriter.write(trx, FINANCIAL_CREDIT_NOTE_POSTED, {
        schema: ctx.schema,
        entityType: 'financial_credit_note',
        entityId: id,
        action: 'posted',
        actorUserId: ctx.actorUserId,
        occurredAt: new Date(),
        metadata: {
          noteNumber: note.noteNumber,
          noteDate: note.noteDate,
          customerId: note.customerId,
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
    allocations: { salesInvoiceId: string; amount: Money }[],
  ): Promise<FinancialCreditNoteWithDetails> {
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'financial_credit_notes', [id]);
      await lockRowsForUpdate(trx, 'sales_invoices', allocations.map((a) => a.salesInvoiceId));
      const note = await this.getById(trx, id);
      if (note.status !== 'posted') {
        throw new BusinessRuleError(`Only a posted credit note can be allocated (status "${note.status}").`, {
          code: 'FINANCIAL_CREDIT_NOTE.NOT_ALLOCATABLE',
          params: { number: note.noteNumber, status: note.status },
        });
      }
      let requested = 0n;
      const byInvoice = new Map<string, bigint>();
      for (const allocation of allocations) {
        if (allocation.amount.currency !== note.currency) {
          throw new BusinessRuleError(`Allocations must be in ${note.currency}.`, {
            code: 'FINANCIAL_CREDIT_NOTE.CURRENCY_MISMATCH',
            params: { currency: note.currency, lineCurrency: allocation.amount.currency },
          });
        }
        const minor = allocation.amount.toMinorUnits();
        requested += minor;
        byInvoice.set(allocation.salesInvoiceId, (byInvoice.get(allocation.salesInvoiceId) ?? 0n) + minor);
      }
      if (requested > note.unallocatedAmount.toMinorUnits()) {
        throw new BusinessRuleError('The allocations are more than what is left on the credit note.', {
          code: 'FINANCIAL_CREDIT_NOTE.ALLOCATION_EXCEEDS_AVAILABLE',
          params: { requested: formatMinor(requested), available: formatMinor(note.unallocatedAmount.toMinorUnits()) },
        });
      }
      for (const [invoiceId, amount] of byInvoice) {
        const invoice = await this.invoiceOf(trx, invoiceId, note.customerId);
        if (invoice.currency !== note.currency) {
          throw new BusinessRuleError(`Invoice ${invoice.number} is in ${invoice.currency}.`, {
            code: 'FINANCIAL_CREDIT_NOTE.CURRENCY_MISMATCH',
            params: { currency: note.currency, lineCurrency: invoice.currency },
          });
        }
        const open = await this.invoiceOutstanding(trx, invoiceId);
        if (amount > open) {
          throw new BusinessRuleError(`Only ${formatMinor(open)} is still open on invoice ${invoice.number}.`, {
            code: 'FINANCIAL_CREDIT_NOTE.ALLOCATION_EXCEEDS_OUTSTANDING',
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
  ): Promise<FinancialCreditNoteWithDetails> {
    const reason = input.reason.trim();
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'financial_credit_notes', [id]);
      const note = await this.getById(trx, id);
      if (note.status !== 'posted') {
        throw new BusinessRuleError(`Only a posted credit note can be voided (status "${note.status}").`, {
          code: 'FINANCIAL_CREDIT_NOTE.NOT_VOIDABLE',
          params: { number: note.noteNumber, status: note.status },
        });
      }
      const voidDate = input.date ? toIsoDay(input.date) : localIsoDate();
      if (voidDate < note.noteDate) {
        throw new BusinessRuleError(`The void date ${voidDate} is before the note date ${note.noteDate}.`, {
          code: 'FINANCIAL_CREDIT_NOTE.VOID_BEFORE_NOTE',
          params: { date: voidDate, noteDate: note.noteDate },
        });
      }
      await assertDocumentDate(trx, voidDate, { future: true });
      const updated = await trx
        .updateTable('financial_credit_notes')
        .set({ status: 'voided', void_date: voidDate, void_reason: reason, voided_at: new Date(), voided_by: ctx.actorUserId, updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'posted')
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) !== 1) throw statusChanged('FINANCIAL_CREDIT_NOTE', id);
      await this.outboxWriter.write(trx, FINANCIAL_CREDIT_NOTE_VOIDED, {
        schema: ctx.schema,
        entityType: 'financial_credit_note',
        entityId: id,
        action: 'voided',
        actorUserId: ctx.actorUserId,
        occurredAt: new Date(),
        metadata: { noteNumber: note.noteNumber, customerId: note.customerId, voidDate, reason },
      });
    });
    return this.getById(db, id);
  }

  async cancel(db: Kysely<TenantDatabase>, id: string): Promise<FinancialCreditNoteWithDetails> {
    const updated = await db
      .updateTable('financial_credit_notes')
      .set({ status: 'cancelled', updated_at: new Date() })
      .where('id', '=', id)
      .where('status', '=', 'draft')
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) !== 1) {
      const note = await this.getById(db, id);
      throw new BusinessRuleError(`Only a draft credit note can be cancelled (status "${note.status}").`, {
        code: 'FINANCIAL_CREDIT_NOTE.NOT_CANCELLABLE',
        params: { number: note.noteNumber, status: note.status },
      });
    }
    return this.getById(db, id);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const deleted = await db
      .deleteFrom('financial_credit_notes')
      .where('id', '=', id)
      .where('status', 'in', ['draft', 'cancelled'])
      .executeTakeFirst();
    if (Number(deleted.numDeletedRows) !== 1) {
      const note = await this.getById(db, id);
      throw new BusinessRuleError(`Credit note ${note.noteNumber} is "${note.status}" and cannot be deleted.`, {
        code: 'FINANCIAL_CREDIT_NOTE.NOT_DELETABLE',
        params: { number: note.noteNumber, status: note.status },
      });
    }
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /** A posted invoice of this customer: its number, currency and branch. */
  private async invoiceOf(
    db: Kysely<TenantDatabase>,
    invoiceId: string,
    customerId: string,
  ): Promise<{ number: string; currency: string; branchId: string | null }> {
    const invoice = await db
      .selectFrom('sales_invoices as si')
      .innerJoin('sales_orders as so', 'so.id', 'si.sales_order_id')
      .select(['si.invoice_number', 'si.status', 'si.branch_id', 'so.customer_id'])
      .where('si.id', '=', invoiceId)
      .executeTakeFirst();
    if (!invoice) throw entityNotFound('SALES_INVOICE', invoiceId);
    if (invoice.status !== 'posted') {
      throw new BusinessRuleError(`Invoice ${invoice.invoice_number} is not posted.`, {
        code: 'FINANCIAL_CREDIT_NOTE.INVOICE_NOT_POSTED',
        params: { invoice: invoice.invoice_number, status: invoice.status },
      });
    }
    if (invoice.customer_id !== customerId) {
      throw new BusinessRuleError(`Invoice ${invoice.invoice_number} belongs to another customer.`, {
        code: 'FINANCIAL_CREDIT_NOTE.INVOICE_CUSTOMER_MISMATCH',
        params: { invoice: invoice.invoice_number },
      });
    }
    const lines = await this.invoiceLines.listBySalesInvoiceId(db, invoiceId);
    return { number: invoice.invoice_number, currency: calculateSalesInvoiceTotal(lines).currency, branchId: invoice.branch_id };
  }

  /** The invoice's total minus what receipts and posted notes already settled on it. */
  private async invoiceOutstanding(db: Kysely<TenantDatabase>, invoiceId: string): Promise<bigint> {
    const lines = await this.invoiceLines.listBySalesInvoiceId(db, invoiceId);
    const total = calculateSalesInvoiceTotal(lines).toMinorUnits();
    const settled = (await this.settlements.sumAllocatedAmountBySalesInvoiceIds(db, [invoiceId]))[invoiceId]?.toMinorUnits() ?? 0n;
    const open = total - settled;
    return open > 0n ? open : 0n;
  }

  /** The tax rules on the invoice's lines (one of each kind), the default for a free-text line. */
  private async invoiceTaxRules(db: Kysely<TenantDatabase>, invoiceId: string): Promise<string[]> {
    const lines = await this.invoiceLines.listBySalesInvoiceId(db, invoiceId);
    const byKind = new Map<string, string>();
    for (const line of lines) for (const tax of line.taxes) if (!byKind.has(tax.kind)) byKind.set(tax.kind, tax.taxRuleId);
    return [...byKind.values()];
  }

  private async insertAllocation(db: Kysely<TenantDatabase>, noteId: string, invoiceId: string, amount: bigint): Promise<void> {
    await db
      .insertInto('financial_credit_note_allocations')
      .values({ id: randomUUID(), financial_credit_note_id: noteId, sales_invoice_id: invoiceId, amount: amount.toString() })
      .execute();
  }

  private async allocatedByNote(db: Kysely<TenantDatabase>, ids: string[]): Promise<Map<string, bigint>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .selectFrom('financial_credit_note_allocations')
      .select(['financial_credit_note_id', (eb) => eb.fn.sum<string>('amount').as('total')])
      .where('financial_credit_note_id', 'in', ids)
      .groupBy('financial_credit_note_id')
      .execute();
    return new Map(rows.map((r) => [r.financial_credit_note_id, BigInt(String(r.total).split('.')[0]!)]));
  }
}

function toDomain(row: Selectable<FinancialCreditNotesTable>, customerName: string | null, allocatedMinor: bigint): FinancialCreditNote {
  const m = (value: string | bigint) => Money.fromMinorUnits(BigInt(value), row.currency);
  const total = BigInt(row.total_amount);
  // A voided note settles nothing any more.
  const allocated = row.status === 'posted' ? allocatedMinor : 0n;
  return {
    id: row.id,
    noteNumber: row.note_number,
    customerId: row.customer_id,
    customerName,
    branchId: row.branch_id,
    status: row.status as FinancialCreditNoteStatus,
    noteDate: toIsoDay(row.note_date),
    reason: row.reason as FinancialNoteReason,
    salesInvoiceId: row.sales_invoice_id,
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

function lineToDomain(row: Selectable<FinancialCreditNoteLinesTable>, currency: string): FinancialCreditNoteLine {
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
  row: Selectable<FinancialCreditNoteAllocationsTable>,
  invoiceNumber: string | null,
  currency: string,
): FinancialCreditNoteAllocation {
  return {
    id: row.id,
    salesInvoiceId: row.sales_invoice_id,
    invoiceNumber,
    amount: Money.fromMinorUnits(BigInt(row.amount), currency),
    createdAt: row.created_at,
  };
}

function formatMinor(value: bigint): string {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}
