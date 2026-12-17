import { resolvePaymentTreasury } from '../../../../shared/treasury/treasury-reader';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';
import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import {
  PAYMENT_RECEIVED_REPOSITORY,
  type PaymentReceivedRepository,
} from '../ports/payment-received.repository';
import {
  PAYMENT_ALLOCATION_REPOSITORY,
  type PaymentAllocationRepository,
} from '../ports/payment-allocation.repository';
import { CUSTOMER_REPOSITORY, type CustomerRepository } from '../ports/customer.repository';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../ports/sales-order.repository';
import { SALES_INVOICE_REPOSITORY, type SalesInvoiceRepository } from '../ports/sales-invoice.repository';
import {
  SALES_INVOICE_LINE_REPOSITORY,
  type SalesInvoiceLineRepository,
} from '../ports/sales-invoice-line.repository';
import { Money } from '@erp-platform/shared-kernel';
import { calculateSalesInvoiceTotal } from '../../domain/sales-invoice.entity';
import {
  calculateUnallocatedAmount,
  cashPart,
  settlementDiscountPercent,
  type PaymentReceived,
  type PaymentReceivedWithAllocations,
  type CreatePaymentReceivedInput,
} from '../../domain/payment-received.entity';
import { BusinessRuleError, isPostgresForeignKeyViolation } from '../errors';
import { entityNotFound, statusChanged } from '../../../../shared/errors/entity-errors';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { localIsoDate } from '../../../../shared/time/local-date';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { assertDocumentDate } from '../../../../shared/time/document-date-guard';
import { AppSettingsRepository } from '../../../../shared/app-settings/app-settings.repository';
import { OVERRIDE_LIMITS_PERMISSION } from './sales-limits.service';
import { assertMappingsConfigured } from '../../../../shared/accounting-mappings/accounting-mapping-guard';
import { TreasuryMovementRegistry } from '../../../../shared/treasury/treasury-movements';
import { toIsoDay } from '../../../../shared/time/document-date-guard';
import { SalesRegisterService } from './sales-register.service';
import { currentRepId } from '../../../../shared/sales-scope/sales-scope';

type AllocationInput = { salesInvoiceId: string; allocatedAmount: Money; settlementDiscount?: Money };

/**
 * Payments Received (master doc §10, step 4 — Sales, Stage 6, the last
 * baseline entity in the master document's Sales entity list
 * [مستقر]). See migration 0046's comment for the full design
 * rationale (why this exists in Sales when Purchases has no equivalent,
 * the allocation shape, column naming precedent).
 *
 * Same two-step + Outbox shape as SalesInvoicesService: create()
 * persists a 'draft' payment (with its allocations, if any, created in
 * the same transaction); post() is the one-way door that flips the
 * payment to 'posted' and writes the 'sales.payment_received.posted'
 * outbox record atomically with that status flip (CLAUDE.md §2.7) — a
 * payment reducing what a customer owes is exactly as ledger-worthy as
 * an invoice creating that debt. post() therefore needs `schema` and
 * `actorUserId` as real parameters, same deliberate exception as
 * SalesInvoicesService.post()/PurchaseInvoicesService.post().
 *
 * Allocation validation (create() and post() both re-check, since time
 * passes between the two and another payment could post against the
 * same invoice meanwhile):
 *  - every allocation's sales invoice must exist, be 'posted' (only a
 *    posted invoice is a real receivable), and belong to the same
 *    customer as the payment (via the invoice's sales order).
 *  - every allocation's currency must match both the invoice's total
 *    currency and this payment's own `amount` currency — no
 *    multi-currency conversion logic exists anywhere in this codebase.
 *  - the sum of allocations against one invoice (within this payment,
 *    added to every other *posted* payment's allocations against that
 *    same invoice) must not exceed that invoice's total.
 *  - the sum of every allocation on this payment must not exceed the
 *    payment's own `amount` — a payment can under-allocate (leaving
 *    on-account credit) but never over-allocate.
 *
 * allocate() applies an already-*posted* payment's unallocated
 * remainder to one or more additional sales invoices — closing what
 * was originally a deliberately deferred gap (see
 * claude/sales-module-status.md, Stage 6). Only a posted payment can
 * be allocated further (a draft payment's allocations are still only
 * set at create() time — no update() on the payment header itself,
 * same "cancel/recreate a wrong draft" precedent as every other Sales
 * document). allocate() reuses validateAllocations() with the
 * *unallocated remainder* as the ceiling instead of the full payment
 * amount, and writes its own 'sales.payment_received.allocated' outbox
 * record — no new cash moves, but which invoice's receivable balance
 * is reduced does change, which is still ledger-relevant (CLAUDE.md
 * §2.7).
 */
@Injectable()
export class PaymentsReceivedService {
  constructor(
    @Inject(PAYMENT_RECEIVED_REPOSITORY) private readonly payments: PaymentReceivedRepository,
    @Inject(PAYMENT_ALLOCATION_REPOSITORY) private readonly allocations: PaymentAllocationRepository,
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(SALES_ORDER_REPOSITORY) private readonly salesOrders: SalesOrderRepository,
    @Inject(SALES_INVOICE_REPOSITORY) private readonly salesInvoices: SalesInvoiceRepository,
    @Inject(SALES_INVOICE_LINE_REPOSITORY) private readonly salesInvoiceLines: SalesInvoiceLineRepository,
    private readonly numberingSequences: NumberingSequencesService,
    private readonly outboxWriter: OutboxWriterService,
    private readonly appSettings: AppSettingsRepository,
    private readonly treasuryMovements: TreasuryMovementRegistry,
    private readonly register: SalesRegisterService,
  ) {}

  list(db: Kysely<TenantDatabase>): Promise<PaymentReceived[]> {
    return this.payments.list(db);
  }

  /**
   * Gap #46: a bounced cheque re-presented counts again — only while each invoice it was allocated to still has
   * that much outstanding (another receipt may have settled it since the bounce).
   */
  async assertAllocationsStillOpen(db: Kysely<TenantDatabase>, paymentId: string): Promise<void> {
    const payment = await this.payments.findById(db, paymentId);
    if (!payment) throw entityNotFound('PAYMENT', paymentId);
    const allocations = await this.allocations.listByPaymentReceivedId(db, paymentId);
    await this.validateAllocations(
      db,
      payment.customerId,
      payment.amount.currency,
      payment.amount,
      allocations.map((a) => ({ salesInvoiceId: a.salesInvoiceId, allocatedAmount: a.allocatedAmount, settlementDiscount: a.settlementDiscount })),
    );
  }

  listByCustomerId(db: Kysely<TenantDatabase>, customerId: string): Promise<PaymentReceived[]> {
    return this.payments.listByCustomerId(db, customerId);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<PaymentReceivedWithAllocations> {
    const payment = await this.payments.findById(db, id);
    if (!payment) throw entityNotFound('PAYMENT', id);
    const allocations = await this.allocations.listByPaymentReceivedId(db, id);
    return { ...payment, allocations, unallocatedAmount: calculateUnallocatedAmount(payment.amount, allocations) };
  }

  /**
   * Settlement (early-payment) discounts (migration 0135): above 'sales.maxDiscountPercent' of the
   * settled invoices' totals only a holder of 'sales.override_limits' may give one.
   */
  private async assertSettlementDiscountLimit(
    db: Kysely<TenantDatabase>,
    allocations: AllocationInput[],
    invoiceTotals: ReadonlyMap<string, Money>,
    permissions: readonly string[],
  ): Promise<void> {
    if (!allocations.some((a) => a.settlementDiscount && !a.settlementDiscount.isZero())) return;
    // With Accounting on, the discount needs its account now — not as a failed posting later.
    const accounting = await db
      .selectFrom('tenant_feature_toggles')
      .select('enabled')
      .where('feature_key', '=', 'accounting')
      .executeTakeFirst();
    if (accounting?.enabled !== false) {
      await assertMappingsConfigured(db, [{ column: 'sales_discount_account_id', label: 'خصم مسموح به' }]);
    }
    if (permissions.includes(OVERRIDE_LIMITS_PERMISSION)) return;
    const limit = await this.appSettings.get(db, 'sales.maxDiscountPercent');
    if (limit === null) return;
    const discountByInvoice = new Map<string, bigint>();
    for (const a of allocations) {
      discountByInvoice.set(a.salesInvoiceId, (discountByInvoice.get(a.salesInvoiceId) ?? 0n) + (a.settlementDiscount?.toMinorUnits() ?? 0n));
    }
    const percent = settlementDiscountPercent(
      [...discountByInvoice].map(([invoiceId, discountMinor]) => ({
        discountMinor,
        invoiceTotalMinor: invoiceTotals.get(invoiceId)?.toMinorUnits() ?? 0n,
      })),
    );
    if (percent > limit + 0.005) {
      throw new BusinessRuleError(`Settlement discount ${percent}% is above the limit of ${limit}%.`, {
        code: 'SALES_LIMITS.DISCOUNT_ABOVE_LIMIT',
        params: { discount: percent, limit },
      });
    }
  }

  /**
   * Validates every allocation against its invoice's outstanding
   * balance and currency, returning the resolved invoice map so
   * create()/post() don't refetch. Shared between create() (checked
   * against what create() is about to persist) and post() (re-checked
   * against what's already persisted, in case time has passed).
   */
  private async validateAllocations(
    db: Kysely<TenantDatabase>,
    customerId: string,
    currency: string,
    ceiling: Money,
    allocationInputs: AllocationInput[],
  ): Promise<Map<string, Money>> {
    const invoiceTotals = new Map<string, Money>();
    if (allocationInputs.length === 0) return invoiceTotals;

    const invoiceIds = [...new Set(allocationInputs.map((a) => a.salesInvoiceId))];
    const alreadyAllocated = await this.allocations.sumAllocatedAmountBySalesInvoiceIds(db, invoiceIds);
    const credited = await this.register.returnCreditByInvoice(db, invoiceIds);

    const requestedByInvoice = new Map<string, Money>();
    for (const allocation of allocationInputs) {
      const running = requestedByInvoice.get(allocation.salesInvoiceId);
      requestedByInvoice.set(
        allocation.salesInvoiceId,
        running ? running.add(allocation.allocatedAmount) : allocation.allocatedAmount,
      );
    }

    let totalRequested = Money.zero(currency);
    for (const allocation of allocationInputs) {
      if (allocation.allocatedAmount.currency !== currency) {
        throw new BusinessRuleError(
          `Allocation currency "${allocation.allocatedAmount.currency}" does not match the payment's ` +
            `own currency "${currency}" — this codebase has no multi-currency conversion.`,
          {
            code: 'PAYMENT.ALLOCATION_CURRENCY_MISMATCH',
            params: { allocationCurrency: allocation.allocatedAmount.currency, paymentCurrency: currency },
          },
        );
      }
      const discount = allocation.settlementDiscount;
      if (discount && !discount.isZero()) {
        if (discount.currency !== currency || discount.isNegative() || discount.greaterThan(allocation.allocatedAmount)) {
          throw new BusinessRuleError('A settlement discount must be between zero and the amount settled on its invoice.', {
            code: 'PAYMENT.SETTLEMENT_DISCOUNT_INVALID',
          });
        }
      }
      // The ceiling is cash: a settlement discount settles the invoice without money.
      totalRequested = totalRequested.add(cashPart(allocation));
    }
    if (totalRequested.greaterThan(ceiling)) {
      throw new BusinessRuleError(
        `Total allocated amount (${totalRequested.toDecimalString()}) exceeds the available amount to ` +
          `allocate (${ceiling.toDecimalString()}).`,
        {
          code: 'PAYMENT.ALLOCATION_EXCEEDS_AVAILABLE',
          params: { requested: totalRequested.toDecimalString(), available: ceiling.toDecimalString() },
        },
      );
    }

    for (const invoiceId of invoiceIds) {
      const invoice = await this.salesInvoices.findById(db, invoiceId);
      if (!invoice) throw entityNotFound('SALES_INVOICE', invoiceId);
      if (invoice.status !== 'posted') {
        throw new BusinessRuleError(
          `Sales invoice "${invoiceId}" is "${invoice.status}" — only a posted invoice can receive a payment.`,
          { code: 'PAYMENT.INVOICE_NOT_POSTED', params: { id: invoiceId, status: invoice.status } },
        );
      }

      const order = await this.salesOrders.findById(db, invoice.salesOrderId);
      if (!order || order.customerId !== customerId) {
        throw new BusinessRuleError(
          `Sales invoice "${invoiceId}" does not belong to customer "${customerId}".`,
          { code: 'PAYMENT.INVOICE_CUSTOMER_MISMATCH', params: { invoiceId, customerId } },
        );
      }

      const lines = await this.salesInvoiceLines.listBySalesInvoiceId(db, invoiceId);
      const invoiceTotal = calculateSalesInvoiceTotal(lines);
      invoiceTotals.set(invoiceId, invoiceTotal);
      const requested = requestedByInvoice.get(invoiceId)!;
      if (requested.currency !== invoiceTotal.currency) {
        throw new BusinessRuleError(
          `Allocation currency "${requested.currency}" does not match sales invoice "${invoiceId}"'s ` +
            `currency "${invoiceTotal.currency}".`,
          {
            code: 'PAYMENT.INVOICE_CURRENCY_MISMATCH',
            params: { requestedCurrency: requested.currency, invoiceCurrency: invoiceTotal.currency },
          },
        );
      }

      const alreadyPaid = alreadyAllocated[invoiceId] ?? Money.zero(invoiceTotal.currency);
      // Returns already took part of the invoice off (gap #94): only the rest is still owed. Financial credit notes
      // are in alreadyPaid (migration 0142).
      const creditedMoney = Money.fromMinorUnits(credited.get(invoiceId) ?? 0n, invoiceTotal.currency);
      const remaining = invoiceTotal.subtract(alreadyPaid).subtract(creditedMoney);
      const outstanding = remaining.isNegative() ? Money.zero(invoiceTotal.currency) : remaining;
      if (requested.greaterThan(outstanding)) {
        throw new BusinessRuleError(
          `Cannot allocate ${requested.toDecimalString()} to sales invoice "${invoiceId}" — only ` +
            `${outstanding.toDecimalString()} is still outstanding (total ${invoiceTotal.toDecimalString()}, ` +
            `already paid ${alreadyPaid.toDecimalString()}, credited ${creditedMoney.toDecimalString()}).`,
          {
            code: 'PAYMENT.ALLOCATION_EXCEEDS_OUTSTANDING',
            params: {
              requested: requested.toDecimalString(),
              outstanding: outstanding.toDecimalString(),
              total: invoiceTotal.toDecimalString(),
              alreadyPaid: alreadyPaid.toDecimalString(),
              credited: creditedMoney.toDecimalString(),
            },
          },
        );
      }
    }
    return invoiceTotals;
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: CreatePaymentReceivedInput,
    /** Passed by the controller (a user creating it): checks the settlement-discount limit. */
    permissions?: readonly string[],
  ): Promise<PaymentReceivedWithAllocations> {
    const customer = await this.customers.findById(db, input.customerId);
    if (!customer) throw entityNotFound('CUSTOMER', input.customerId);

    const allocationInputs = input.allocations ?? [];
    const invoiceTotals = await this.validateAllocations(db, input.customerId, input.amount.currency, input.amount, allocationInputs);
    if (permissions) await this.assertSettlementDiscountLimit(db, allocationInputs, invoiceTotals, permissions);
    const settlementDiscount = allocationInputs.reduce(
      (sum, a) => (a.settlementDiscount ? sum.add(a.settlementDiscount) : sum),
      Money.zero(input.amount.currency),
    );
    const isCheque = input.paymentMethod === 'check';
    if (isCheque && !input.posSessionId && (!input.cheque?.number?.trim() || !input.cheque.dueDate)) {
      throw new BusinessRuleError('A cheque receipt needs the cheque number and due date.', { code: 'CHEQUE.DETAILS_REQUIRED' });
    }
    // A cheque reaches a bank only when it is collected (ChequesService.collect).
    const treasuryId = isCheque
      ? null
      : await resolvePaymentTreasury(db, {
          treasuryId: input.treasuryId,
          paymentMethod: input.paymentMethod,
          currency: input.amount.currency,
          userId: input.actorUserId,
          direction: 'deposit',
          branchId: input.posSessionId ? await resolveBranchId(db, { posSessionId: input.posSessionId }) : null,
        });

    const collectedByRepId =
      input.collectedByRepId === undefined
        ? ((input.actorUserId ? await currentRepId(db, input.actorUserId) : null) ?? customer.salesRepId ?? null)
        : await assertCollector(db, input.collectedByRepId);

    try {
      return await withTransaction(db, async (trx) => {
        const allocated = await this.numberingSequences.allocateNext(trx, 'payment_received', null);

        const payment = await this.payments.create(trx, {
          paymentNumber: allocated.formatted,
          customerId: input.customerId,
          paymentDate: input.paymentDate ?? null,
          paymentMethod: input.paymentMethod,
          referenceNumber: input.referenceNumber ?? null,
          amount: input.amount,
          settlementDiscount,
          notes: input.notes ?? null,
          customFields: input.customFields ?? {},
          posSessionId: input.posSessionId ?? null,
          treasuryId,
          collectedByRepId,
          cheque: isCheque && input.cheque ? { number: input.cheque.number.trim(), bank: input.cheque.bank ?? null, dueDate: input.cheque.dueDate } : null,
        });

        const createdAllocations = [];
        for (const allocation of allocationInputs) {
          createdAllocations.push(
            await this.allocations.create(trx, payment.id, {
              salesInvoiceId: allocation.salesInvoiceId,
              allocatedAmount: allocation.allocatedAmount,
              settlementDiscount: allocation.settlementDiscount,
            }),
          );
        }

        return {
          ...payment,
          allocations: createdAllocations,
          unallocatedAmount: calculateUnallocatedAmount(payment.amount, createdAllocations),
        };
      });
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new BusinessRuleError('The given customer or sales invoice does not exist.', {
          code: 'PAYMENT.CUSTOMER_OR_INVOICE_NOT_FOUND',
        });
      }
      if (err instanceof Error && err.message.includes('No numbering sequence configured')) {
        throw new BusinessRuleError(
          'No numbering sequence configured for payments received yet. ' +
            'Create one for document type "payment_received" via Settings → Numbering Sequences first.',
          { code: 'PAYMENT.NO_NUMBERING_SEQUENCE' },
        );
      }
      throw err;
    }
  }

  /**
   * The one-way door, and the reason this stage needs the (already
   * globally available) Outbox. In one DB transaction: flips the
   * payment to 'posted', then writes the outbox record for
   * 'sales.payment_received.posted' — atomically, via
   * OutboxWriterService, using the SAME `trx`. Nothing is published on
   * the plain Event Bus here; OutboxDispatcherService (shared/outbox/)
   * picks the row up on its own schedule and does that.
   */
  async post(
    db: Kysely<TenantDatabase>,
    id: string,
    schema: string,
    actorUserId: string | null,
  ): Promise<PaymentReceivedWithAllocations> {
    const existing = await this.payments.findById(db, id);
    if (!existing) throw entityNotFound('PAYMENT', id);
    if (existing.status !== 'draft') {
      throw new BusinessRuleError(
        `Cannot post payment "${id}" from its current status "${existing.status}" (expected "draft").`,
        { code: 'PAYMENT.NOT_POSTABLE', params: { id, status: existing.status } },
      );
    }

    return withTransaction(db, async (trx) => {
      const allocations = await this.allocations.listByPaymentReceivedId(trx, id);
      await assertDocumentDate(trx, existing.paymentDate);
      // Under a lock on the invoices: another payment can't take the same outstanding balance meanwhile.
      await lockRowsForUpdate(trx, 'sales_invoices', allocations.map((a) => a.salesInvoiceId));
      await this.validateAllocations(
        trx,
        existing.customerId,
        existing.amount.currency,
        existing.amount,
        allocations.map((a) => ({ salesInvoiceId: a.salesInvoiceId, allocatedAmount: a.allocatedAmount, settlementDiscount: a.settlementDiscount })),
      );
      const updated = await this.payments.updateStatus(trx, id, 'posted', 'draft');
      if (!updated) throw statusChanged('PAYMENT', id);
      if (updated.paymentMethod === 'check') {
        await trx
          .updateTable('payments_received')
          .set({ cheque_status: 'in_hand', cheque_status_date: updated.paymentDate ?? localIsoDate() })
          .where('id', '=', id)
          .execute();
      }

      await this.outboxWriter.write(trx, 'sales.payment_received.posted', {
        schema,
        entityType: 'payment_received',
        entityId: id,
        action: 'posted',
        actorUserId,
        metadata: {
          customerId: updated.customerId,
          paymentNumber: updated.paymentNumber,
          paymentDate: updated.paymentDate,
          paymentMethod: updated.paymentMethod,
          treasuryId: updated.treasuryId,
          amount: { amountMinorUnits: updated.amount.toMinorUnits().toString(), currency: updated.amount.currency },
          // Migration 0135: Dr discount allowed / Cr receivables, no cash.
          settlementDiscount: {
            amountMinorUnits: updated.settlementDiscount.toMinorUnits().toString(),
            currency: updated.settlementDiscount.currency,
          },
          allocations: allocations.map((a) => ({
            allocationId: a.id,
            salesInvoiceId: a.salesInvoiceId,
            allocatedAmount: {
              amountMinorUnits: a.allocatedAmount.toMinorUnits().toString(),
              currency: a.allocatedAmount.currency,
            },
          })),
        },
        occurredAt: new Date(),
      });

      return { ...updated, allocations, unallocatedAmount: calculateUnallocatedAmount(updated.amount, allocations) };
    });
  }

  /**
   * Applies a *posted* payment's unallocated remainder to one or more
   * additional sales invoices — see this class's comment for why this
   * exists and how it reuses validateAllocations(). Writes its own
   * 'sales.payment_received.allocated' outbox record, atomic with the
   * new payment_allocations rows, so needs `schema`/`actorUserId` as
   * real parameters, same deliberate exception as post().
   */
  async allocate(
    db: Kysely<TenantDatabase>,
    id: string,
    schema: string,
    actorUserId: string | null,
    newAllocations: { salesInvoiceId: string; allocatedAmount: Money }[],
  ): Promise<PaymentReceivedWithAllocations> {
    if (newAllocations.length === 0) {
      throw new BusinessRuleError('At least one allocation must be given.', {
        code: 'PAYMENT.AT_LEAST_ONE_ALLOCATION_REQUIRED',
      });
    }

    const existing = await this.payments.findById(db, id);
    if (!existing) throw entityNotFound('PAYMENT', id);
    if (existing.status !== 'posted') {
      throw new BusinessRuleError(
        `Cannot allocate payment "${id}" — only a posted payment has a confirmed remainder to allocate ` +
          `(current status "${existing.status}").`,
        { code: 'PAYMENT.NOT_ALLOCATABLE', params: { id, status: existing.status } },
      );
    }

    return withTransaction(db, async (trx) => {
      // Lock the payment (two allocations of the same remainder) and the invoices (two payments on one balance).
      await lockRowsForUpdate(trx, 'payments_received', [id]);
      await lockRowsForUpdate(trx, 'sales_invoices', newAllocations.map((a) => a.salesInvoiceId));
      const existingAllocations = await this.allocations.listByPaymentReceivedId(trx, id);
      const unallocated = calculateUnallocatedAmount(existing.amount, existingAllocations);
      await this.validateAllocations(trx, existing.customerId, existing.amount.currency, unallocated, newAllocations);
      // A foreign-currency allocation books realized exchange differences dated on the payment date:
      // that period must still be open (pre-go-live audit).
      if (existing.amount.currency !== (await companyCurrencyOf(trx))) await assertDocumentDate(trx, existing.paymentDate);

      const createdAllocations = [];
      for (const allocation of newAllocations) {
        createdAllocations.push(
          await this.allocations.create(trx, id, {
            salesInvoiceId: allocation.salesInvoiceId,
            allocatedAmount: allocation.allocatedAmount,
          }),
        );
      }

      await this.outboxWriter.write(trx, 'sales.payment_received.allocated', {
        schema,
        entityType: 'payment_received',
        entityId: id,
        action: 'allocated',
        actorUserId,
        metadata: {
          customerId: existing.customerId,
          allocations: createdAllocations.map((a) => ({
            allocationId: a.id,
            salesInvoiceId: a.salesInvoiceId,
            allocatedAmount: {
              amountMinorUnits: a.allocatedAmount.toMinorUnits().toString(),
              currency: a.allocatedAmount.currency,
            },
          })),
        },
        occurredAt: new Date(),
      });

      const allAllocations = [...existingAllocations, ...createdAllocations];
      return {
        ...existing,
        allocations: allAllocations,
        unallocatedAmount: calculateUnallocatedAmount(existing.amount, allAllocations),
      };
    });
  }

  /**
   * Voids a POSTED receipt (gaps #87 / #69) — the correction for a receipt recorded by mistake.
   * Nothing is deleted: the receipt becomes 'voided' and keeps its number, the void date, reason
   * and user. Its allocations stop counting (balances read posted payments only), so the invoices
   * it paid are open again; 'sales.payment_received.voided' makes Accounting post the mirror of
   * every entry the receipt made, dated on the void date. Refused when the money has moved on:
   * a cheque collected / endorsed (bounce it or void the supplier payment instead), a POS receipt
   * (the session's cash count settles it), a receipt of a posted marketplace settlement, or a
   * cash box that no longer holds the amount.
   */
  async void(
    db: Kysely<TenantDatabase>,
    id: string,
    input: { reason: string; date?: string | null },
    ctx: { schema: string; actorUserId: string | null },
  ): Promise<PaymentReceivedWithAllocations> {
    const reason = input.reason.trim();
    return withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'payments_received', [id]);
      const existing = await this.payments.findById(trx, id);
      if (!existing) throw entityNotFound('PAYMENT', id);
      if (existing.status !== 'posted') {
        throw new BusinessRuleError(`Only a posted receipt can be voided (status "${existing.status}").`, {
          code: 'PAYMENT.NOT_VOIDABLE',
          params: { number: existing.paymentNumber, status: existing.status },
        });
      }
      const paymentDay = toIsoDay(existing.paymentDate ?? existing.createdAt);
      const voidDate = input.date ? toIsoDay(input.date) : localIsoDate();
      if (voidDate < paymentDay) {
        throw new BusinessRuleError(`The void date ${voidDate} is before the receipt date ${paymentDay}.`, {
          code: 'PAYMENT.VOID_BEFORE_PAYMENT',
          params: { date: voidDate, paymentDate: paymentDay },
        });
      }
      await assertDocumentDate(trx, voidDate, { future: true });
      if (existing.paymentMethod === 'check' && existing.cheque?.status !== 'in_hand') {
        throw new BusinessRuleError('The cheque is no longer in hand — it cannot be voided.', {
          code: 'PAYMENT.VOID_CHEQUE_NOT_IN_HAND',
          params: { number: existing.paymentNumber, chequeStatus: existing.cheque?.status ?? '' },
        });
      }
      if (existing.posSessionId) {
        throw new BusinessRuleError('A receipt taken in a POS session is settled by that session.', {
          code: 'PAYMENT.VOID_POS',
          params: { number: existing.paymentNumber },
        });
      }
      const settlement = await trx
        .selectFrom('channel_settlements')
        .select('settlement_number')
        .where('payment_received_id', '=', id)
        .where('status', '=', 'posted')
        .executeTakeFirst();
      if (settlement) {
        throw new BusinessRuleError('This receipt belongs to a posted marketplace settlement.', {
          code: 'PAYMENT.VOID_CHANNEL_SETTLEMENT',
          params: { number: existing.paymentNumber, settlement: settlement.settlement_number },
        });
      }
      // The money leaves the cash box it entered: it must still be there (banks may go negative).
      if (existing.paymentMethod !== 'check') {
        await this.treasuryMovements.assertCanWithdraw(trx, existing.treasuryId, existing.amount.toMinorUnits());
      }

      const voided = await trx
        .updateTable('payments_received')
        .set({ status: 'voided', void_date: voidDate, void_reason: reason, voided_at: new Date(), voided_by: ctx.actorUserId, updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'posted')
        .executeTakeFirst();
      if (Number(voided.numUpdatedRows) !== 1) throw statusChanged('PAYMENT', id);

      await this.outboxWriter.write(trx, 'sales.payment_received.voided', {
        schema: ctx.schema,
        entityType: 'payment_received',
        entityId: id,
        action: 'voided',
        actorUserId: ctx.actorUserId,
        metadata: { paymentNumber: existing.paymentNumber, customerId: existing.customerId, voidDate, reason },
        occurredAt: new Date(),
      });

      const after = await this.payments.findById(trx, id);
      const allocations = await this.allocations.listByPaymentReceivedId(trx, id);
      return { ...after!, allocations, unallocatedAmount: calculateUnallocatedAmount(after!.amount, allocations) };
    });
  }

  /** Gap #95: who collected the money (null = nobody); any status but cancelled. */
  async setCollector(db: Kysely<TenantDatabase>, id: string, repId: string | null): Promise<{ before: PaymentReceived; after: PaymentReceived }> {
    const before = await this.payments.findById(db, id);
    if (!before) throw entityNotFound('PAYMENT', id);
    if (before.status === 'cancelled') {
      throw new BusinessRuleError('A cancelled receipt cannot change its collector.', { code: 'PAYMENT.COLLECTOR_CANCELLED' });
    }
    const after = await this.payments.setCollector(db, id, await assertCollector(db, repId));
    if (!after) throw entityNotFound('PAYMENT', id);
    return { before, after };
  }

  async cancel(db: Kysely<TenantDatabase>, id: string): Promise<PaymentReceived> {
    const existing = await this.payments.findById(db, id);
    if (!existing) throw entityNotFound('PAYMENT', id);
    if (existing.status !== 'draft') {
      throw new BusinessRuleError(
        `Cannot cancel payment "${id}" from its current status "${existing.status}" (expected "draft") — ` +
          'a posted payment is a ledger-worthy fact; reversing one needs a real accounting reversal, not a plain cancel.',
        { code: 'PAYMENT.NOT_CANCELLABLE', params: { id, status: existing.status } },
      );
    }
    const updated = await this.payments.updateStatus(db, id, 'cancelled', 'draft');
    if (!updated) throw statusChanged('PAYMENT', id);
    return updated;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const existing = await this.payments.findById(db, id);
    if (!existing) throw entityNotFound('PAYMENT', id);
    if (existing.status !== 'draft' && existing.status !== 'cancelled') {
      throw new BusinessRuleError(`Payment "${id}" is "${existing.status}" and cannot be deleted.`, {
        code: 'PAYMENT.NOT_DELETABLE',
        params: { id, status: existing.status },
      });
    }
    await this.payments.delete(db, id);
  }
}

/** Gap #95: a chosen collector must be an existing, active sales rep; null = nobody. */
async function assertCollector(db: Kysely<TenantDatabase>, repId: string | null): Promise<string | null> {
  if (repId === null) return null;
  const rep = await db.selectFrom('sales_reps').select('is_active').where('id', '=', repId).executeTakeFirst();
  if (!rep?.is_active) {
    throw new BusinessRuleError('The collector must be an existing, active sales rep.', { code: 'PAYMENT.COLLECTOR_INVALID' });
  }
  return repId;
}

/** Company currency (tenant settings), read-only. */
async function companyCurrencyOf(db: Kysely<TenantDatabase>): Promise<string> {
  const row = await db.selectFrom('tenant_settings').select('currency_code').limit(1).executeTakeFirst();
  return row?.currency_code ?? 'EGP';
}
