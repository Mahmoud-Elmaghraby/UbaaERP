import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { AppSettingsRepository } from '../../../../shared/app-settings/app-settings.repository';
import { CustomerLedgerSource } from '../../infrastructure/statements/customer-ledger.source';
import { SalesEventPublisher } from '../../infrastructure/events/sales-event-publisher';
import {
  evaluateCreditLimit,
  parseCreditLimitMode,
  parseOverdueInvoiceMode,
  summarizeOverdue,
  type CreditLimitMode,
  type OverdueInvoiceMode,
  type OverdueSummary,
} from '../../domain/customer-credit';
import { calculateSalesOrderTotal } from '../../domain/sales-order.entity';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../ports/sales-order.repository';
import { SALES_ORDER_LINE_REPOSITORY, type SalesOrderLineRepository } from '../ports/sales-order-line.repository';
import { SalesRegisterService } from './sales-register.service';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { BusinessRuleError } from '../errors';

export interface CustomerCreditCheck {
  mode: CreditLimitMode;
  currency: string;
  limitMinor: bigint | null;
  balanceMinor: bigint;
  /** Confirmed orders not invoiced yet (W1). */
  pendingOrdersMinor: bigint;
  /** His cheques still in hand — the balance already counts them as paid (W1). */
  chequesInHandMinor: bigint;
  exposureMinor: bigint;
  exceeded: boolean;
  blocked: boolean;
  overdueMode: OverdueInvoiceMode;
  graceDays: number;
  overdue: OverdueSummary;
  /** 'block' mode, invoices overdue and the user may not override. */
  overdueBlocked: boolean;
  /** Walk-in / system default customer: never checked. */
  exempt: boolean;
}

/** What a confirm / post passes: the user's override right, the reason they typed, and who / where for the audit log. */
export interface CreditCheckContext {
  canOverride: boolean;
  /** Required when the user goes past a 'block' (limit or overdue invoices) with the override right. */
  overrideReason?: string | null;
  audit?: { schema: string; actorUserId: string | null; documentType: 'sales_order' | 'sales_invoice'; documentId: string };
  /** The document's own order (an invoice being posted): not counted as pending — its amount is the new document. */
  excludeOrderId?: string;
}

const PENDING_ORDER_STATUSES = ['confirmed', 'partially_delivered', 'fully_delivered'];

/**
 * Customer credit limits (migration 0109) and overdue invoices (W1, docs/handover/10-simulation-report.md).
 * The balance is the customer sub-ledger (same source as the statement / account summary): opening + posted invoices
 * − credit notes − posted receipts, in the customer's currency; the exposure adds confirmed orders not invoiced yet and
 * cheques still in hand. Called by SalesOrdersService.confirm() and SalesInvoicesService.post() only when the request
 * comes from a user (the controllers), inside their transaction; POS and the automatic order behind a direct invoice
 * never go through it.
 */
@Injectable()
export class CustomerCreditService {
  constructor(
    private readonly settings: AppSettingsRepository,
    private readonly ledger: CustomerLedgerSource,
    private readonly register: SalesRegisterService,
    @Inject(SALES_ORDER_REPOSITORY) private readonly orders: SalesOrderRepository,
    @Inject(SALES_ORDER_LINE_REPOSITORY) private readonly orderLines: SalesOrderLineRepository,
    private readonly events: SalesEventPublisher,
  ) {}

  async check(
    db: Kysely<TenantDatabase>,
    customerId: string,
    amount: { minor: bigint; currency: string } | null,
    canOverride: boolean,
    options: { excludeOrderId?: string; lock?: boolean } = {},
  ): Promise<CustomerCreditCheck> {
    let customerQuery = db
      .selectFrom('customers')
      .select(['credit_limit_amount', 'default_currency', 'is_system_default'])
      .where('id', '=', customerId);
    // Two postings for the same customer at once would both see the old balance: the second waits for the first.
    if (options.lock) customerQuery = customerQuery.forUpdate();
    const customer = await customerQuery.executeTakeFirst();
    if (!customer) throw entityNotFound('CUSTOMER', customerId);
    const stored = await this.settings.getMany(db, ['sales.creditLimitMode', 'sales.overdueInvoiceMode', 'sales.overdueGraceDays']);
    const mode = parseCreditLimitMode(stored['sales.creditLimitMode']);
    const overdueMode = parseOverdueInvoiceMode(stored['sales.overdueInvoiceMode']);
    const graceDays = Number(stored['sales.overdueGraceDays'] ?? 0) || 0;
    const currency = customer.default_currency;
    const limitMinor = customer.credit_limit_amount === null ? null : BigInt(customer.credit_limit_amount);
    const exempt = customer.is_system_default;

    // Nothing to compute when the check can't apply.
    const skip = mode === 'off' || limitMinor === null || exempt;
    let balanceMinor = 0n;
    let pendingOrdersMinor = 0n;
    let chequesInHandMinor = 0n;
    if (!skip) {
      const entries = await this.ledger.listEntries(db, customerId);
      balanceMinor = entries.filter((e) => e.currency === currency).reduce((sum, e) => sum + e.amountMinor, 0n);
      [pendingOrdersMinor, chequesInHandMinor] = await Promise.all([
        this.pendingOrders(db, customerId, currency, options.excludeOrderId),
        this.chequesInHand(db, customerId, currency),
      ]);
    }
    let overdue: OverdueSummary = { count: 0, amountMinor: 0n, oldestDays: 0 };
    if (overdueMode !== 'off' && !exempt) {
      const open = await this.register.invoices(db, { customerId, openOnly: true });
      overdue = summarizeOverdue(
        open.filter((i) => i.currency === currency).map((i) => ({ overdueDays: i.overdueDays, outstandingMinor: BigInt(i.outstandingMinorUnits) })),
        graceDays,
      );
    }
    // A document in another currency can't be compared to the limit without a rate — counted as 0.
    const amountMinor = amount && amount.currency === currency ? amount.minor : 0n;
    const result = evaluateCreditLimit({
      mode: skip ? 'off' : mode,
      limitMinor,
      balanceMinor,
      committedMinor: pendingOrdersMinor + chequesInHandMinor,
      amountMinor,
      canOverride,
    });
    return {
      mode,
      currency,
      limitMinor,
      balanceMinor,
      pendingOrdersMinor,
      chequesInHandMinor,
      ...result,
      overdueMode,
      graceDays,
      overdue,
      overdueBlocked: overdueMode === 'block' && overdue.count > 0 && !canOverride,
      exempt,
    };
  }

  /**
   * Refuses a sale on credit in 'block' mode (over the limit, or invoices overdue) unless the user may override; one
   * who may override must give a reason, which goes to the audit log. Call inside the document's transaction.
   */
  async assertWithinLimit(db: Kysely<TenantDatabase>, customerId: string, amount: Money, context: CreditCheckContext): Promise<void> {
    const result = await this.check(db, customerId, { minor: amount.toMinorUnits(), currency: amount.currency }, context.canOverride, {
      excludeOrderId: context.excludeOrderId,
      lock: true,
    });
    const fmt = (minor: bigint) => Money.fromMinorUnits(minor, result.currency).toDecimalString();
    const overLimit = result.mode === 'block' && result.exceeded && result.limitMinor !== null;
    const overdue = result.overdueMode === 'block' && result.overdue.count > 0;
    if (!overLimit && !overdue) return;

    if (!context.canOverride) {
      if (overLimit) {
        throw new BusinessRuleError(
          `Customer "${customerId}" would owe ${fmt(result.exposureMinor)} ${result.currency}, above the credit limit of ${fmt(result.limitMinor!)}.`,
          {
            code: 'CUSTOMER.CREDIT_LIMIT_EXCEEDED',
            params: { limit: fmt(result.limitMinor!), exposure: fmt(result.exposureMinor), currency: result.currency },
          },
        );
      }
      throw new BusinessRuleError(`Customer "${customerId}" has ${result.overdue.count} overdue invoice(s).`, {
        code: 'CUSTOMER.OVERDUE_INVOICES',
        params: { count: result.overdue.count, amount: fmt(result.overdue.amountMinor), currency: result.currency, days: result.overdue.oldestDays },
      });
    }

    const reason = context.overrideReason?.trim();
    if (!reason) {
      throw new BusinessRuleError('Going past the customer’s credit block needs a reason.', { code: 'CUSTOMER.CREDIT_OVERRIDE_REASON_REQUIRED' });
    }
    if (context.audit) {
      this.events.publish('customer', 'credit_override', {
        schema: context.audit.schema,
        entityId: customerId,
        actorUserId: context.audit.actorUserId,
        metadata: {
          reason,
          documentType: context.audit.documentType,
          documentId: context.audit.documentId,
          currency: result.currency,
          amount: fmt(amount.toMinorUnits()),
          ...(overLimit ? { limit: fmt(result.limitMinor!), exposure: fmt(result.exposureMinor) } : {}),
          ...(overdue ? { overdueInvoices: result.overdue.count, overdueAmount: fmt(result.overdue.amountMinor), oldestOverdueDays: result.overdue.oldestDays } : {}),
        },
      });
    }
  }

  /**
   * Confirmed orders' totals not invoiced yet: order total − its invoices' net (drafts included, so a direct invoice's
   * automatic order isn't counted twice). Orders whose invoices already reach the lines' gross are left out in SQL.
   */
  private async pendingOrders(db: Kysely<TenantDatabase>, customerId: string, currency: string, excludeOrderId?: string): Promise<bigint> {
    let candidates = db
      .selectFrom('sales_orders as so')
      .innerJoin('sales_order_lines as l', 'l.sales_order_id', 'so.id')
      .select([
        'so.id',
        sql<string>`COALESCE((SELECT SUM(COALESCE(si.net_total, 0)) FROM sales_invoices si WHERE si.sales_order_id = so.id AND si.status <> 'cancelled'), 0)::text`.as('invoiced'),
      ])
      .where('so.customer_id', '=', customerId)
      .where('so.status', 'in', PENDING_ORDER_STATUSES)
      // Gap #90: a closed order's undelivered rest is no longer owed. What was delivered of it and not invoiced yet
      // still counts (the order total is capped at what its confirmed deliveries took).
      .groupBy('so.id')
      .having(
        sql<boolean>`COALESCE((SELECT SUM(COALESCE(si.net_total, 0)) FROM sales_invoices si WHERE si.sales_order_id = so.id AND si.status <> 'cancelled'), 0) < SUM(l.quantity::numeric * l.unit_price_amount::numeric)`,
      );
    if (excludeOrderId) candidates = candidates.where('so.id', '!=', excludeOrderId);
    const rows = await candidates.execute();
    if (rows.length === 0) return 0n;
    const lines = await this.orderLines.listBySalesOrderIds(db, rows.map((r) => r.id));
    let total = 0n;
    for (const row of rows) {
      const order = await this.orders.findById(db, row.id);
      let own = lines.filter((l) => l.salesOrderId === row.id);
      if (!order || own.length === 0) continue;
      if (order.closedAt) {
        // Gap #90: only what was delivered of a closed order is owed.
        const delivered = await this.deliveredByLine(db, own.map((l) => l.id));
        own = own.map((l) => ({ ...l, quantity: Math.min(l.quantity, delivered.get(l.id) ?? 0) })).filter((l) => l.quantity > 0);
        if (own.length === 0) continue;
      }
      let totalAmount;
      try {
        ({ totalAmount } = calculateSalesOrderTotal(order, own));
      } catch {
        continue; // A fixed header discount above what was delivered: nothing owed from the order.
      }
      if (totalAmount.currency !== currency) continue;
      const remaining = totalAmount.toMinorUnits() - BigInt(row.invoiced);
      if (remaining > 0n) total += remaining;
    }
    return total;
  }

  /** What confirmed deliveries took of each order line (the line's own unit). */
  private async deliveredByLine(db: Kysely<TenantDatabase>, lineIds: string[]): Promise<Map<string, number>> {
    const rows = await db
      .selectFrom('delivery_lines as dl')
      .innerJoin('deliveries as d', 'd.id', 'dl.delivery_id')
      .select(['dl.sales_order_line_id as line_id', sql<string>`SUM(dl.quantity_delivered::numeric)::text`.as('quantity')])
      .where('d.status', '=', 'confirmed')
      .where('dl.sales_order_line_id', 'in', lineIds)
      .groupBy('dl.sales_order_line_id')
      .execute();
    return new Map(rows.map((r) => [r.line_id, Number(r.quantity)]));
  }

  /** His cheques received and not collected yet (in hand). */
  private async chequesInHand(db: Kysely<TenantDatabase>, customerId: string, currency: string): Promise<bigint> {
    const row = await db
      .selectFrom('payments_received')
      .select(sql<string>`COALESCE(SUM(amount_amount), 0)::text`.as('total'))
      .where('customer_id', '=', customerId)
      .where('status', '=', 'posted')
      .where('payment_method', '=', 'check')
      .where('cheque_status', '=', 'in_hand')
      .where('amount_currency', '=', currency)
      .executeTakeFirst();
    return BigInt(row?.total ?? '0');
  }
}
