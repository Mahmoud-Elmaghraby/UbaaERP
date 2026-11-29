import { localIsoDate } from '../../../../shared/time/local-date';
import { Injectable, Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import { JournalEntriesService } from '../../application/services/journal-entries.service';
import { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import { LedgerAmountService } from '../../application/services/ledger-amount.service';
import { BusinessRuleError } from '../../application/errors';
import type { AccountingSettings } from '../../domain/accounting-settings.entity';
import { resolveTreasuryAccount } from '../../application/services/treasury-account-resolver';
import { paymentCustomerId, receivableAccountFor, refundCustomerId } from '../../application/services/posting-accounts';
import type { CreateJournalEntryLineInput } from '../../domain/journal-entry.entity';

/** PaymentsReceivedService.post()'s outbox metadata (sales.payment_received.posted). */
export interface PaymentPostedMetadata {
  customerId?: string;
  paymentNumber?: string;
  paymentDate?: string | null;
  paymentMethod?: string;
  treasuryId?: string | null;
  /** Outbox rows written before migration 0095. */
  bankAccountId?: string | null;
  amount: { amountMinorUnits: string; currency: string };
  /**
   * Migration 0135: settlement (early-payment) discount — settles the customer's invoices like
   * the cash does, but nothing enters the treasury (Dr discount allowed / Cr receivables).
   */
  settlementDiscount?: { amountMinorUnits: string; currency: string } | null;
  allocations?: { allocationId?: string; salesInvoiceId: string; allocatedAmount: { amountMinorUnits: string; currency: string } }[];
}

/** SupplierPaymentsService.post()'s outbox metadata (purchases.supplier_payment.posted). */
export interface SupplierPaymentPostedMetadata {
  supplierId?: string;
  paymentNumber?: string;
  paymentDate?: string | null;
  paymentMethod?: string;
  treasuryId?: string | null;
  /** Outbox rows written before migration 0095. */
  bankAccountId?: string | null;
  /** A customer cheque endorsed over to the supplier (migration 0112) — paid out of أوراق قبض. */
  endorsedChequeId?: string | null;
  amount: { amountMinorUnits: string; currency: string };
  /**
   * Migration 0151: early-payment discount the supplier gave — settles the payable like the cash does, but nothing
   * leaves the treasury (Dr payables / Cr «خصم مكتسب», purchase_allowances_account_id).
   */
  settlementDiscount?: { amountMinorUnits: string; currency: string } | null;
  allocations?: { allocationId?: string; purchaseInvoiceId: string; allocatedAmount: { amountMinorUnits: string; currency: string } }[];
}

/** The void of a posted payment (sales.payment_received.voided / purchases.supplier_payment.voided, migration 0141). */
export interface PaymentVoidedMetadata {
  paymentNumber?: string;
  voidDate?: string;
  reason?: string;
}

/** CustomerRefundsService's outbox metadata (sales.customer_refund.posted / .cancelled). */
export interface CustomerRefundMetadata {
  refundNumber: string;
  refundDate: string;
  paymentMethod?: string;
  treasuryId: string | null;
  amount: { amountMinorUnits: string; currency: string };
}

/** Outbox metadata of a cheque status change (sales.cheque.* / purchases.cheque.*). */
export interface ChequeEventMetadata {
  paymentNumber: string;
  chequeNumber: string | null;
  /** The status date (collection / bounce / clearing). */
  date: string;
  /** The receipt's / payment's own date — the rate the cheque entered the ledger at. */
  paymentDate: string | null;
  treasuryId: string | null;
  amount: { amountMinorUnits: string; currency: string };
  /** Migration 0156: the cheque_events row — each step's entry is keyed by it (absent on older events). */
  eventId?: string;
  /** The receipt's / payment's settlement discount, undone with a bounce and restored with a re-presentation. */
  settlementDiscount?: { amountMinorUnits: string; currency: string } | null;
}

/**
 * Money actually changing hands. A customer receipt debits where the money
 * went — the chosen bank account's ledger account, else cash for a cash
 * receipt, else the default bank account — and credits Accounts
 * Receivable for the whole amount (an unallocated remainder is simply the
 * customer's credit balance). Allocation to invoices is sub-ledger
 * bookkeeping in Sales and posts nothing.
 *
 * A supplier payment is the mirror: debit Accounts Payable for the whole
 * amount (an unallocated remainder is an advance to the supplier) and
 * credit where the money came from, resolved the same way.
 */
@Injectable()
export class AccountingPaymentPostingListener {
  private readonly logger = new Logger(AccountingPaymentPostingListener.name);

  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly journalEntries: JournalEntriesService,
    private readonly accountingSettings: AccountingSettingsService,
    private readonly ledgerAmounts: LedgerAmountService,
  ) {}

  @OnOutboxEvent('sales.payment_received.posted', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handlePaymentReceived(payload: DomainEventPayload): Promise<void> {
    const metadata = payload.metadata as unknown as PaymentPostedMetadata | undefined;
    if (!metadata?.amount) {
      this.logger.warn(`Received 'sales.payment_received.posted' with no amount — ignoring.`);
      return;
    }
    if (metadata.amount.amountMinorUnits === '0' && (metadata.settlementDiscount?.amountMinorUnits ?? '0') === '0') return;

    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const receivable = await receivableAccountFor(
      db,
      metadata.customerId ?? (await paymentCustomerId(db, payload.entityId)),
      required(settings.accountsReceivableAccountId, 'حساب العملاء'),
    );
    // A cheque isn't money in the bank yet: it waits in أوراق قبض until collected.
    const treasury =
      metadata.paymentMethod === 'check'
        ? required(settings.notesReceivableAccountId, 'حساب أوراق القبض')
        : await this.treasuryAccount(db, settings, metadata);

    const entryDate = metadata.paymentDate ?? localIsoDate(payload.occurredAt);
    const { amountMinorUnits, tenantCurrency, wasConverted } = await this.ledgerAmounts.toLedger(
      db,
      metadata.amount,
      entryDate,
    );
    const discountMinorUnits = await this.settlementDiscountInLedger(db, metadata.settlementDiscount, entryDate);
    const discountAccount = discountMinorUnits !== '0' ? required(settings.salesDiscountAccountId, 'خصم مسموح به') : null;
    const number = metadata.paymentNumber ?? payload.entityId;
    await this.journalEntries.createAuto(db, {
      entryDate,
      description: wasConverted
        ? `تحصيل من عميل — ${number} (${metadata.amount.currency} → ${tenantCurrency})`
        : `تحصيل من عميل — ${number}`,
      lines: receiptLines(treasury, receivable, amountMinorUnits, discountAccount, discountMinorUnits),
      sourceReferenceType: 'payment_received',
      sourceReferenceId: payload.entityId,
    });
    await this.postExchangeDifferences(db, 'customer', payload.entityId, entryDate, metadata.allocations ?? []);
  }

  /** The settlement discount in the ledger currency ('0' when none). */
  private async settlementDiscountInLedger(
    db: Kysely<TenantDatabase>,
    discount: { amountMinorUnits: string; currency: string } | null | undefined,
    entryDate: string,
  ): Promise<string> {
    if (!discount || discount.amountMinorUnits === '0') return '0';
    return (await this.ledgerAmounts.toLedger(db, discount, entryDate)).amountMinorUnits;
  }

  /** A later allocation of a posted customer payment to more invoices. */
  @OnOutboxEvent('sales.payment_received.allocated', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handlePaymentReceivedAllocated(payload: DomainEventPayload): Promise<void> {
    const metadata = payload.metadata as unknown as Pick<PaymentPostedMetadata, 'allocations'> | undefined;
    if (!metadata?.allocations?.length) return;
    const db = this.connections.getClient(payload.schema);
    const row = await db.selectFrom('payments_received').select('payment_date').where('id', '=', payload.entityId).executeTakeFirst();
    const paymentDate = row?.payment_date ? calendarDate(row.payment_date) : localIsoDate(payload.occurredAt);
    await this.postExchangeDifferences(db, 'customer', payload.entityId, paymentDate, metadata.allocations);
  }

  @OnOutboxEvent('purchases.supplier_payment.posted', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleSupplierPayment(payload: DomainEventPayload): Promise<void> {
    const metadata = payload.metadata as unknown as SupplierPaymentPostedMetadata | undefined;
    if (!metadata?.amount) {
      this.logger.warn(`Received 'purchases.supplier_payment.posted' with no amount — ignoring.`);
      return;
    }
    if (metadata.amount.amountMinorUnits === '0' && (metadata.settlementDiscount?.amountMinorUnits ?? '0') === '0') return;

    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const payable = required(settings.accountsPayableAccountId, 'حساب الموردين');
    // An endorsed customer cheque leaves أوراق قبض; our own cheque waits in أوراق دفع until the bank pays it.
    const treasury = metadata.endorsedChequeId
      ? required(settings.notesReceivableAccountId, 'حساب أوراق القبض')
      : metadata.paymentMethod === 'check'
        ? required(settings.notesPayableAccountId, 'حساب أوراق الدفع')
        : await this.treasuryAccount(db, settings, metadata);

    const entryDate = metadata.paymentDate ?? localIsoDate(payload.occurredAt);
    const { amountMinorUnits, tenantCurrency, wasConverted } = await this.ledgerAmounts.toLedger(
      db,
      metadata.amount,
      entryDate,
    );
    // An endorsed cheque sits in أوراق قبض at its receipt date's rate: it leaves at that rate, and
    // the payable is settled at today's — the difference is a realized exchange gain / loss.
    let creditMinorUnits = amountMinorUnits;
    if (metadata.endorsedChequeId && wasConverted) {
      const chequeDate = await this.chequeReceiptDate(db, metadata.endorsedChequeId);
      if (chequeDate && chequeDate !== entryDate) {
        creditMinorUnits = (await this.ledgerAmounts.toLedger(db, metadata.amount, chequeDate)).amountMinorUnits;
      }
    }
    // > 0: the payable was settled for more local currency than the cheque carried in → gain.
    const fxDiff = BigInt(amountMinorUnits) - BigInt(creditMinorUnits);
    const fxLines = [];
    if (fxDiff !== 0n) {
      const fx = required(settings.exchangeGainLossAccountId, 'حساب أرباح وخسائر فروق العملة');
      fxLines.push(
        fxDiff > 0n
          ? { accountId: fx, debitAmountMinorUnits: '0', creditAmountMinorUnits: fxDiff.toString() }
          : { accountId: fx, debitAmountMinorUnits: (-fxDiff).toString(), creditAmountMinorUnits: '0' },
      );
    }
    const discountMinorUnits = await this.settlementDiscountInLedger(db, metadata.settlementDiscount, entryDate);
    const discountLines =
      discountMinorUnits !== '0'
        ? [
            { accountId: payable, debitAmountMinorUnits: discountMinorUnits, creditAmountMinorUnits: '0' },
            { accountId: required(settings.purchaseAllowancesAccountId, 'خصم مكتسب'), debitAmountMinorUnits: '0', creditAmountMinorUnits: discountMinorUnits },
          ]
        : [];
    const cashLines =
      amountMinorUnits !== '0'
        ? [
            { accountId: payable, debitAmountMinorUnits: amountMinorUnits, creditAmountMinorUnits: '0' },
            { accountId: treasury, debitAmountMinorUnits: '0', creditAmountMinorUnits: creditMinorUnits },
          ]
        : [];
    const number = metadata.paymentNumber ?? payload.entityId;
    await this.journalEntries.createAuto(db, {
      entryDate,
      description: wasConverted
        ? `سداد لمورد — ${number} (${metadata.amount.currency} → ${tenantCurrency})`
        : `سداد لمورد — ${number}`,
      lines: [...cashLines, ...fxLines, ...discountLines],
      sourceReferenceType: 'supplier_payment',
      sourceReferenceId: payload.entityId,
    });
    await this.postExchangeDifferences(db, 'supplier', payload.entityId, entryDate, metadata.allocations ?? []);
  }

  /**
   * A voided receipt / supplier payment (migration 0141): the mirror of every entry it made — the
   * payment itself and its realized exchange differences — dated on the void date. When none exists
   * yet the payment's own posting hasn't run: throwing makes the outbox retry this later.
   */
  @OnOutboxEvent('sales.payment_received.voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handlePaymentReceivedVoided(payload: DomainEventPayload): Promise<void> {
    return this.reverseVoidedPayment(payload, 'payment_received', 'payments_received', 'إلغاء سند قبض');
  }

  @OnOutboxEvent('purchases.supplier_payment.voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handleSupplierPaymentVoided(payload: DomainEventPayload): Promise<void> {
    return this.reverseVoidedPayment(payload, 'supplier_payment', 'supplier_payments', 'إلغاء سند صرف لمورد');
  }

  private async reverseVoidedPayment(
    payload: DomainEventPayload,
    sourceType: 'payment_received' | 'supplier_payment',
    table: 'payments_received' | 'supplier_payments',
    label: string,
  ): Promise<void> {
    const m = payload.metadata as unknown as PaymentVoidedMetadata | undefined;
    const db = this.connections.getClient(payload.schema);
    const row = await db.selectFrom(table).select(['amount_amount', 'payment_number']).where('id', '=', payload.entityId).executeTakeFirst();
    if (!row) return;
    const number = m?.paymentNumber ?? row.payment_number;
    const reversed = await this.journalEntries.reverseAutoEntriesOf(db, payload.entityId, {
      sourceReferenceTypes: [sourceType, 'payment_fx'],
      entryDate: m?.voidDate ?? localIsoDate(payload.occurredAt),
      description: m?.reason ? `${label} — ${number} (${m.reason})` : `${label} — ${number}`,
    });
    if (reversed === 0 && row.amount_amount !== '0') {
      throw new BusinessRuleError(`The entry of ${number} is not posted yet — its void waits for it.`, {
        code: 'JOURNAL_ENTRY.VOID_BEFORE_POSTING',
        params: { number },
      });
    }
  }

  /** Money paid back to a customer: Dr Receivables / Cr the treasury it left (a cancellation reverses it). */
  @OnOutboxEvent('sales.customer_refund.posted', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handleCustomerRefund(payload: DomainEventPayload): Promise<void> {
    return this.postRefund(payload, false);
  }

  @OnOutboxEvent('sales.customer_refund.cancelled', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handleCustomerRefundCancelled(payload: DomainEventPayload): Promise<void> {
    return this.postRefund(payload, true);
  }

  private async postRefund(payload: DomainEventPayload, reverse: boolean): Promise<void> {
    const m = payload.metadata as unknown as CustomerRefundMetadata | undefined;
    if (!m?.amount || m.amount.amountMinorUnits === '0') return;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const receivable = await receivableAccountFor(
      db,
      await refundCustomerId(db, payload.entityId),
      required(settings.accountsReceivableAccountId, 'حساب العملاء'),
    );
    const treasury = await this.treasuryAccount(db, settings, m);
    const { amountMinorUnits } = await this.ledgerAmounts.toLedger(db, m.amount, m.refundDate);
    const [debitAccount, creditAccount] = reverse ? [treasury, receivable] : [receivable, treasury];
    await this.journalEntries.createAuto(db, {
      entryDate: m.refundDate,
      description: reverse ? `إلغاء رد مبلغ لعميل — ${m.refundNumber}` : `رد مبلغ لعميل — ${m.refundNumber}`,
      lines: [
        { accountId: debitAccount, debitAmountMinorUnits: amountMinorUnits, creditAmountMinorUnits: '0' },
        { accountId: creditAccount, debitAmountMinorUnits: '0', creditAmountMinorUnits: amountMinorUnits },
      ],
      sourceReferenceType: reverse ? 'customer_refund_cancel' : 'customer_refund',
      sourceReferenceId: payload.entityId,
    });
  }

  /** A received cheque was collected: أوراق قبض → the bank it was deposited in. */
  @OnOutboxEvent('sales.cheque.collected', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleChequeCollected(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ChequeEventMetadata;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const bank = await this.treasuryAccount(db, settings, { treasuryId: m.treasuryId, paymentMethod: 'bank_transfer' });
    await this.postCheque(db, payload, m, bank, required(settings.notesReceivableAccountId, 'حساب أوراق القبض'), 'cheque_collected', `تحصيل شيك ${m.chequeNumber ?? ''} — ${m.paymentNumber}`);
  }

  /** Gap #46: a collection undone — the money leaves the bank, the cheque is back in أوراق قبض. */
  @OnOutboxEvent('sales.cheque.collection_reversed', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleChequeCollectionReversed(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ChequeEventMetadata;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const bank = await this.treasuryAccount(db, settings, { treasuryId: m.treasuryId, paymentMethod: 'bank_transfer' });
    await this.postCheque(
      db,
      payload,
      m,
      required(settings.notesReceivableAccountId, 'حساب أوراق القبض'),
      bank,
      'cheque_collected_reversal',
      `تراجع عن تحصيل شيك ${m.chequeNumber ?? ''} — ${m.paymentNumber}`,
    );
  }

  /** Gap #46: a bounced cheque re-presented — back in أوراق قبض, the customer's debt (and the discount it carried) settled again. */
  @OnOutboxEvent('sales.cheque.represented', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleChequeRepresented(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ChequeEventMetadata;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const receivable = await receivableAccountFor(db, await paymentCustomerId(db, payload.entityId), required(settings.accountsReceivableAccountId, 'حساب العملاء'));
    await this.postCheque(
      db,
      payload,
      m,
      required(settings.notesReceivableAccountId, 'حساب أوراق القبض'),
      receivable,
      'cheque_bounced_reversal',
      `إعادة تقديم شيك ${m.chequeNumber ?? ''} — ${m.paymentNumber}`,
      { accountId: () => required(settings.salesDiscountAccountId, 'خصم مسموح به'), side: 'debit' },
    );
  }

  /** A received cheque bounced: the customer owes it again (أوراق قبض → العملاء). */
  @OnOutboxEvent('sales.cheque.bounced', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleChequeBounced(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ChequeEventMetadata;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    await this.postCheque(
      db,
      payload,
      m,
      await receivableAccountFor(
        db,
        await paymentCustomerId(db, payload.entityId),
        required(settings.accountsReceivableAccountId, 'حساب العملاء'),
      ),
      required(settings.notesReceivableAccountId, 'حساب أوراق القبض'),
      'cheque_bounced',
      `شيك مرتد ${m.chequeNumber ?? ''} — ${m.paymentNumber}`,
      // The settlement discount given with the receipt no longer stands: the customer owes it again too.
      { accountId: () => required(settings.salesDiscountAccountId, 'خصم مسموح به'), side: 'credit' },
    );
  }

  /** An issued cheque cleared: أوراق دفع → the bank account it was drawn on. */
  @OnOutboxEvent('purchases.cheque.cleared', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleChequeCleared(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ChequeEventMetadata;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const bank = await this.treasuryAccount(db, settings, { treasuryId: m.treasuryId, paymentMethod: 'bank_transfer' });
    await this.postCheque(db, payload, m, required(settings.notesPayableAccountId, 'حساب أوراق الدفع'), bank, 'cheque_cleared', `صرف شيك ${m.chequeNumber ?? ''} — ${m.paymentNumber}`);
  }

  /** Gap #46: a clearing undone — the money is back in the bank, the cheque outstanding in أوراق دفع again. */
  @OnOutboxEvent('purchases.cheque.clearing_reversed', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleChequeClearingReversed(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ChequeEventMetadata;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const bank = await this.treasuryAccount(db, settings, { treasuryId: m.treasuryId, paymentMethod: 'bank_transfer' });
    await this.postCheque(db, payload, m, bank, required(settings.notesPayableAccountId, 'حساب أوراق الدفع'), 'cheque_cleared_reversal', `تراجع عن صرف شيك ${m.chequeNumber ?? ''} — ${m.paymentNumber}`);
  }

  /**
   * Gap #46: our issued cheque bounced — it leaves أوراق دفع and the supplier is owed again, with the early-payment
   * discount that came with the payment (Dr أوراق دفع + خصم مكتسب / Cr الموردين).
   */
  @OnOutboxEvent('purchases.cheque.bounced', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleIssuedChequeBounced(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ChequeEventMetadata;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    await this.postCheque(
      db,
      payload,
      m,
      required(settings.notesPayableAccountId, 'حساب أوراق الدفع'),
      required(settings.accountsPayableAccountId, 'حساب الموردين'),
      'cheque_issued_bounced',
      `شيك صادر مرتد ${m.chequeNumber ?? ''} — ${m.paymentNumber}`,
      { accountId: () => required(settings.purchaseAllowancesAccountId, 'خصم مكتسب'), side: 'debit' },
    );
  }

  /**
   * One cheque status entry: debit / credit the cheque amount, at the original payment's rate. With a settlement
   * discount (bounce / re-presentation), the party line carries amount + discount and the discount account the rest
   * on `side`. Keyed by the cheque event (migration 0156), so each bounce / re-presentation / undo is its own entry.
   */
  private async postCheque(
    db: Kysely<TenantDatabase>,
    payload: DomainEventPayload,
    m: ChequeEventMetadata,
    debitAccountId: string,
    creditAccountId: string,
    sourceReferenceType: string,
    description: string,
    discount?: { accountId: () => string; side: 'debit' | 'credit' },
  ): Promise<void> {
    if (!m?.amount || m.amount.amountMinorUnits === '0') return;
    const rateDate = m.paymentDate ?? m.date;
    const { amountMinorUnits } = await this.ledgerAmounts.toLedger(db, m.amount, rateDate);
    const discountMinor = discount ? await this.settlementDiscountInLedger(db, m.settlementDiscount, rateDate) : '0';
    const lines =
      discount && discountMinor !== '0'
        ? discount.side === 'credit'
          ? [
              { accountId: debitAccountId, debitAmountMinorUnits: (BigInt(amountMinorUnits) + BigInt(discountMinor)).toString(), creditAmountMinorUnits: '0' },
              { accountId: creditAccountId, debitAmountMinorUnits: '0', creditAmountMinorUnits: amountMinorUnits },
              { accountId: discount.accountId(), debitAmountMinorUnits: '0', creditAmountMinorUnits: discountMinor },
            ]
          : [
              { accountId: debitAccountId, debitAmountMinorUnits: amountMinorUnits, creditAmountMinorUnits: '0' },
              { accountId: discount.accountId(), debitAmountMinorUnits: discountMinor, creditAmountMinorUnits: '0' },
              { accountId: creditAccountId, debitAmountMinorUnits: '0', creditAmountMinorUnits: (BigInt(amountMinorUnits) + BigInt(discountMinor)).toString() },
            ]
        : [
            { accountId: debitAccountId, debitAmountMinorUnits: amountMinorUnits, creditAmountMinorUnits: '0' },
            { accountId: creditAccountId, debitAmountMinorUnits: '0', creditAmountMinorUnits: amountMinorUnits },
          ];
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      description,
      lines,
      sourceReferenceType: m.eventId ? `${sourceReferenceType}:${m.eventId}` : sourceReferenceType,
      sourceReferenceId: payload.entityId,
    });
  }

  /** A later allocation of a posted supplier payment to more invoices. */
  @OnOutboxEvent('purchases.supplier_payment.allocated', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleSupplierPaymentAllocated(payload: DomainEventPayload): Promise<void> {
    const metadata = payload.metadata as unknown as Pick<SupplierPaymentPostedMetadata, 'allocations'> | undefined;
    if (!metadata?.allocations?.length) return;
    const db = this.connections.getClient(payload.schema);
    const row = await db.selectFrom('supplier_payments').select('payment_date').where('id', '=', payload.entityId).executeTakeFirst();
    const paymentDate = row?.payment_date ? calendarDate(row.payment_date) : localIsoDate(payload.occurredAt);
    await this.postExchangeDifferences(db, 'supplier', payload.entityId, paymentDate, metadata.allocations);
  }

  /**
   * فروق العملة المحققة. A foreign-currency invoice entered the receivable
   * (payable) at its own date's rate; the payment settling it left at the
   * payment date's rate. For each allocation the difference between the
   * two goes to the exchange gain/loss account, so the customer (supplier)
   * balance in the ledger ends at zero once the invoice is fully paid.
   * One entry per payment and invoice ('payment_fx:<invoice>' / payment).
   */
  private async postExchangeDifferences(
    db: Kysely<TenantDatabase>,
    party: 'customer' | 'supplier',
    paymentId: string,
    paymentDate: string,
    allocations: { allocationId?: string; salesInvoiceId?: string; purchaseInvoiceId?: string; allocatedAmount: { amountMinorUnits: string; currency: string } }[],
  ): Promise<void> {
    if (allocations.length === 0) return;
    const settings = await this.accountingSettings.get(db);
    for (const allocation of allocations) {
      const invoiceId = allocation.salesInvoiceId ?? allocation.purchaseInvoiceId;
      const amount = allocation.allocatedAmount;
      if (!invoiceId || amount.amountMinorUnits === '0') continue;
      const invoice =
        party === 'customer'
          ? await db.selectFrom('sales_invoices').select(['invoice_date', 'created_at']).where('id', '=', invoiceId).executeTakeFirst()
          : await db.selectFrom('purchase_invoices').select(['invoice_date', 'created_at']).where('id', '=', invoiceId).executeTakeFirst();
      if (!invoice) continue;
      const invoiceDate = invoice.invoice_date ? calendarDate(invoice.invoice_date) : localIsoDate(invoice.created_at);
      const atInvoice = await this.ledgerAmounts.toLedger(db, amount, invoiceDate);
      if (!atInvoice.wasConverted) continue;
      const atPayment = await this.ledgerAmounts.toLedger(db, amount, paymentDate);
      // > 0: the payment moved more local currency than the invoice booked.
      const diff = BigInt(atPayment.amountMinorUnits) - BigInt(atInvoice.amountMinorUnits);
      if (diff === 0n) continue;
      const fx = required(settings.exchangeGainLossAccountId, 'حساب أرباح وخسائر فروق العملة');
      const partyAccount =
        party === 'customer'
          ? await receivableAccountFor(
              db,
              await paymentCustomerId(db, paymentId),
              required(settings.accountsReceivableAccountId, 'حساب العملاء'),
            )
          : required(settings.accountsPayableAccountId, 'حساب الموردين');
      const abs = (diff < 0n ? -diff : diff).toString();
      // Customer: AR was credited by the payment's value — more than booked → debit AR back (gain).
      // Supplier: AP was debited by the payment's value — more than booked → credit AP back (loss).
      const partyDebit = party === 'customer' ? diff > 0n : diff < 0n;
      await this.journalEntries.createAuto(db, {
        entryDate: paymentDate,
        description: `فرق عملة محقق — ${amount.currency}`,
        lines: partyDebit
          ? [
              { accountId: partyAccount, debitAmountMinorUnits: abs, creditAmountMinorUnits: '0' },
              { accountId: fx, debitAmountMinorUnits: '0', creditAmountMinorUnits: abs },
            ]
          : [
              { accountId: fx, debitAmountMinorUnits: abs, creditAmountMinorUnits: '0' },
              { accountId: partyAccount, debitAmountMinorUnits: '0', creditAmountMinorUnits: abs },
            ],
        // One difference per allocation: a second allocation to the same invoice is its own entry.
        sourceReferenceType: `payment_fx:${allocation.allocationId ?? invoiceId}`,
        sourceReferenceId: paymentId,
      });
    }
  }

  /** The receipt date of a customer cheque — the rate it entered أوراق قبض at (null when unknown). */
  private async chequeReceiptDate(db: Kysely<TenantDatabase>, chequeId: string): Promise<string | null> {
    const row = await db.selectFrom('payments_received').select('payment_date').where('id', '=', chequeId).executeTakeFirst();
    return row?.payment_date ? calendarDate(row.payment_date) : null;
  }

  /** Where the money sits — see resolveTreasuryAccount. Old outbox rows carry `bankAccountId` (same ids). */
  private treasuryAccount(
    db: Kysely<TenantDatabase>,
    settings: AccountingSettings,
    metadata: { paymentMethod?: string; treasuryId?: string | null; bankAccountId?: string | null },
  ): Promise<string> {
    return resolveTreasuryAccount(db, settings, {
      treasuryId: metadata.treasuryId ?? metadata.bankAccountId ?? null,
      paymentMethod: metadata.paymentMethod,
    });
  }
}

function required(accountId: string | null, label: string): string {
  if (!accountId) {
    throw new BusinessRuleError(`Account mapping "${label}" is not configured.`, {
      code: 'ACCOUNTING_SETTINGS.MAPPING_MISSING',
      params: { account: label },
    });
  }
  return accountId;
}

/** YYYY-MM-DD of a DATE column (pg hands it back as a local-midnight Date despite the string type). */
function calendarDate(value: string | Date): string {
  return typeof value === 'string' ? value.slice(0, 10) : localIsoDate(value);
}

/**
 * A customer receipt's lines: Dr the treasury (cash) + Dr discount allowed (settlement discount,
 * migration 0135) / Cr receivables with both. Zero lines are left out.
 */
export function receiptLines(
  treasury: string,
  receivable: string,
  cashMinorUnits: string,
  discountAccount: string | null,
  discountMinorUnits: string,
): CreateJournalEntryLineInput[] {
  const cash = BigInt(cashMinorUnits);
  const discount = discountAccount ? BigInt(discountMinorUnits) : 0n;
  const lines: CreateJournalEntryLineInput[] = [];
  if (cash !== 0n) lines.push({ accountId: treasury, debitAmountMinorUnits: cash.toString(), creditAmountMinorUnits: '0' });
  if (discount !== 0n) lines.push({ accountId: discountAccount!, debitAmountMinorUnits: discount.toString(), creditAmountMinorUnits: '0' });
  lines.push({ accountId: receivable, debitAmountMinorUnits: '0', creditAmountMinorUnits: (cash + discount).toString() });
  return lines;
}
