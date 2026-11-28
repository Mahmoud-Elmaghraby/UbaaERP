import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { ChequeSummaryDto, DocumentPageDto, ReceivedChequeDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { localIsoDate } from '../../../../shared/time/local-date';
import { resolvePaymentTreasury } from '../../../../shared/treasury/treasury-reader';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { BusinessRuleError } from '../errors';
import { assertDocumentDate } from '../../../../shared/time/document-date-guard';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import { chequeSummary, pageDocuments, toDocumentPageDto, type DocumentListSpec, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';

/**
 * Received cheques as a server-paged list (gap #59): receipts paid by cheque, not voided; the tabs count by cheque
 * status, the date filter is the due date, and the list keeps the cheque portfolio's order — soonest due first.
 * A cheque is its receipt's branch, and a rep's when its customer is.
 */
const CHEQUE_LIST: DocumentListSpec = {
  from: `payments_received d JOIN customers c ON c.id = d.customer_id
    LEFT JOIN treasuries t ON t.id = d.treasury_id
    LEFT JOIN supplier_payments sp ON sp.id = d.cheque_endorsed_to_payment_id
    LEFT JOIN suppliers s ON s.id = sp.supplier_id`,
  extraColumns: 'c.name AS customer_name, t.name AS treasury_name, sp.id AS endorsed_payment_id, s.name AS endorsed_supplier_name',
  dateExpr: 'd.cheque_due_date',
  branchColumn: 'd.branch_id',
  docRepColumn: null,
  customerRepColumn: 'c.sales_rep_id',
  partyColumn: 'd.customer_id',
  searchColumns: ['d.cheque_number', 'd.cheque_bank', 'd.payment_number', 'c.name'],
  baseWhere: "d.payment_method = 'check' AND d.cheque_status IS NOT NULL AND d.status <> 'voided'",
  statusExpr: 'd.cheque_status',
  orderBy: 'd.cheque_due_date ASC NULLS LAST, d.created_at DESC, d.id DESC',
  money: { amount: 'd.amount_amount', currency: 'd.amount_currency' },
};

type ChequeRow = {
  id: string;
  payment_number: string;
  payment_date: string | Date | null;
  amount_amount: string;
  amount_currency: string;
  cheque_number: string | null;
  cheque_bank: string | null;
  cheque_due_date: string | Date | null;
  cheque_status: string | null;
  cheque_status_date: string | Date | null;
  customer_id: string;
  customer_name: string;
  treasury_name: string | null;
  endorsed_payment_id: string | null;
  endorsed_supplier_name: string | null;
};

function isoDay(value: string | Date | null): string | null {
  if (!value) return null;
  return value instanceof Date ? localIsoDate(value) : String(value).slice(0, 10);
}

function toChequeDto(r: ChequeRow): ReceivedChequeDto {
  return {
    id: r.id,
    paymentNumber: r.payment_number,
    paymentDate: isoDay(r.payment_date),
    customerId: r.customer_id,
    customerName: r.customer_name,
    chequeNumber: r.cheque_number,
    bank: r.cheque_bank,
    dueDate: isoDay(r.cheque_due_date),
    status: r.cheque_status as ReceivedChequeDto['status'],
    statusDate: isoDay(r.cheque_status_date),
    amount: { amountMinorUnits: r.amount_amount, currency: r.amount_currency },
    treasuryName: r.treasury_name,
    endorsedToPaymentId: r.endorsed_payment_id,
    endorsedToSupplierName: r.endorsed_supplier_name,
  };
}

/**
 * أوراق القبض — the cheques customers paid with (receipts with payment
 * method 'check', migration 0112). While in hand a cheque sits in the
 * notes-receivable account; collecting it moves it into a bank, a bounce
 * turns the receipt void (the customer owes again, its invoices reopen),
 * and endorsing it to a supplier happens from the supplier payment
 * (Purchases) and is recorded here by ChequeEndorsementListener.
 */
@Injectable()
export class ReceivedChequesService {
  constructor(private readonly outbox: OutboxWriterService) {}

  async list(db: Kysely<TenantDatabase>, filters: { status?: string; customerId?: string } = {}): Promise<ReceivedChequeDto[]> {
    let query = db
      .selectFrom('payments_received as p')
      .innerJoin('customers as c', 'c.id', 'p.customer_id')
      .leftJoin('treasuries as t', 't.id', 'p.treasury_id')
      .leftJoin('supplier_payments as sp', 'sp.id', 'p.cheque_endorsed_to_payment_id')
      .leftJoin('suppliers as s', 's.id', 'sp.supplier_id')
      .select([
        'p.id',
        'p.payment_number',
        'p.payment_date',
        'p.amount_amount',
        'p.amount_currency',
        'p.cheque_number',
        'p.cheque_bank',
        'p.cheque_due_date',
        'p.cheque_status',
        'p.cheque_status_date',
        'p.customer_id',
        'c.name as customer_name',
        't.name as treasury_name',
        'sp.id as endorsed_payment_id',
        's.name as endorsed_supplier_name',
      ])
      .where('p.payment_method', '=', 'check')
      .where('p.cheque_status', 'is not', null)
      // A voided receipt's cheque was never really ours (migration 0141).
      .where('p.status', '!=', 'voided');
    if (filters.status) query = query.where('p.cheque_status', '=', filters.status);
    if (filters.customerId) query = query.where('p.customer_id', '=', filters.customerId);
    const rows = await query.orderBy('p.cheque_due_date').limit(2000).execute();
    return rows.map((r) => ({
      id: r.id,
      paymentNumber: r.payment_number,
      paymentDate: r.payment_date ? String(r.payment_date).slice(0, 10) : null,
      customerId: r.customer_id,
      customerName: r.customer_name,
      chequeNumber: r.cheque_number,
      bank: r.cheque_bank,
      dueDate: r.cheque_due_date ? String(r.cheque_due_date).slice(0, 10) : null,
      status: r.cheque_status as ReceivedChequeDto['status'],
      statusDate: r.cheque_status_date ? String(r.cheque_status_date).slice(0, 10) : null,
      amount: { amountMinorUnits: r.amount_amount, currency: r.amount_currency },
      treasuryName: r.treasury_name,
      endorsedToPaymentId: r.endorsed_payment_id,
      endorsedToSupplierName: r.endorsed_supplier_name,
    }));
  }

  /** One page of the received cheques (gap #59), filtered and scoped in SQL. */
  async page(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPageDto<ReceivedChequeDto>> {
    const result = await pageDocuments<ChequeRow>(db, CHEQUE_LIST, filters, scope, page);
    return toDocumentPageDto(result, result.rows.map(toChequeDto), page);
  }

  /** In hand per currency, due this week and overdue — for the cheques page cards. */
  summary(db: Kysely<TenantDatabase>, scope: ListScope): Promise<ChequeSummaryDto[]> {
    return chequeSummary(db, CHEQUE_LIST, "d.cheque_status = 'in_hand'", scope, localIsoDate());
  }

  /** Deposited and paid by the bank: the money is in `treasuryId` from `date`. */
  async collect(db: Kysely<TenantDatabase>, id: string, input: { treasuryId: string; date?: string | null }, ctx: { schema: string; actorUserId: string | null }): Promise<void> {
    await withTransaction(db, async (trx) => {
      const cheque = await this.inHand(trx, id);
      const treasuryId = await resolvePaymentTreasury(trx, { treasuryId: input.treasuryId, paymentMethod: 'bank_transfer', currency: cheque.amount_currency });
      const date = input.date || localIsoDate();
      await trx
        .updateTable('payments_received')
        .set({ cheque_status: 'collected', cheque_status_date: date, treasury_id: treasuryId, updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      await this.event(trx, 'sales.cheque.collected', cheque, date, treasuryId, ctx);
    });
  }

  /** Returned unpaid: the receipt no longer counts — the customer owes the amount again. */
  async bounce(db: Kysely<TenantDatabase>, id: string, input: { date?: string | null }, ctx: { schema: string; actorUserId: string | null }): Promise<void> {
    await withTransaction(db, async (trx) => {
      const cheque = await this.inHand(trx, id);
      const date = input.date || localIsoDate();
      await trx
        .updateTable('payments_received')
        .set({ status: 'bounced', cheque_status: 'bounced', cheque_status_date: date, updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      await this.event(trx, 'sales.cheque.bounced', cheque, date, null, ctx);
    });
  }

  /** Called when a supplier payment that endorses this cheque is posted. */
  async markEndorsed(db: Kysely<TenantDatabase>, id: string, supplierPaymentId: string, date: string): Promise<void> {
    await db
      .updateTable('payments_received')
      .set({ cheque_status: 'endorsed', cheque_status_date: date, cheque_endorsed_to_payment_id: supplierPaymentId, updated_at: new Date() })
      .where('id', '=', id)
      .where('cheque_status', '=', 'in_hand')
      .execute();
  }

  /** Called when the supplier payment it was endorsed to is voided: the cheque is in hand again. */
  async releaseEndorsed(db: Kysely<TenantDatabase>, id: string, supplierPaymentId: string, date: string): Promise<void> {
    await db
      .updateTable('payments_received')
      .set({ cheque_status: 'in_hand', cheque_status_date: date, cheque_endorsed_to_payment_id: null, updated_at: new Date() })
      .where('id', '=', id)
      .where('cheque_status', '=', 'endorsed')
      .where('cheque_endorsed_to_payment_id', '=', supplierPaymentId)
      .execute();
  }

  private async inHand(trx: Kysely<TenantDatabase>, id: string) {
    await lockRowsForUpdate(trx, 'payments_received', [id]);
    const cheque = await trx.selectFrom('payments_received').selectAll().where('id', '=', id).where('payment_method', '=', 'check').executeTakeFirst();
    if (!cheque) throw entityNotFound('PAYMENT', id);
    const endorsing = await trx
      .selectFrom('supplier_payments')
      .select('payment_number')
      .where('endorsed_cheque_id', '=', id)
      .where('status', 'not in', ['cancelled', 'voided'])
      .executeTakeFirst();
    // A voided receipt keeps its cheque details on record, but the cheque is no longer ours to move.
    if (cheque.status !== 'posted' || cheque.cheque_status !== 'in_hand' || endorsing) {
      throw new BusinessRuleError(`Cheque on receipt "${cheque.payment_number}" is not in hand (${cheque.cheque_status}).`, {
        code: 'CHEQUE.NOT_IN_HAND',
        params: { number: cheque.cheque_number ?? cheque.payment_number, status: endorsing ? 'endorsed' : (cheque.cheque_status ?? '') },
      });
    }
    return cheque;
  }

  private async event(
    trx: Kysely<TenantDatabase>,
    eventType: string,
    cheque: { id: string; payment_number: string; cheque_number: string | null; payment_date: string | null; amount_amount: string; amount_currency: string; customer_id: string },
    date: string,
    treasuryId: string | null,
    ctx: { schema: string; actorUserId: string | null },
  ): Promise<void> {
    // Collect / bounce dated inside a closed accounting period never reach the books (the transaction rolls back).
    await assertDocumentDate(trx, date);
    await this.outbox.write(trx, eventType, {
      schema: ctx.schema,
      entityType: 'payment_received',
      entityId: cheque.id,
      action: eventType.split('.').pop()!,
      actorUserId: ctx.actorUserId,
      occurredAt: new Date(),
      metadata: {
        paymentNumber: cheque.payment_number,
        chequeNumber: cheque.cheque_number,
        date,
        paymentDate: cheque.payment_date ? String(cheque.payment_date).slice(0, 10) : null,
        treasuryId,
        customerId: cheque.customer_id,
        amount: { amountMinorUnits: cheque.amount_amount, currency: cheque.amount_currency },
      },
    });
  }
}
