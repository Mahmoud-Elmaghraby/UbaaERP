import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { vanByWarehouse } from '../../../../shared/vans/rep-vans';
import type { PaymentMethod } from '../../domain/payment-received.entity';
import type { SalesInvoiceWithLines } from '../../domain/sales-invoice.entity';
import { PaymentsReceivedService } from './payments-received.service';
import { SalesInvoicesService } from './sales-invoices.service';

export interface CollectNowInput {
  amount: Money;
  paymentMethod: PaymentMethod;
  treasuryId?: string | null;
  referenceNumber?: string | null;
  cheque?: { number: string; bank?: string | null; dueDate: string } | null;
}

/**
 * «Collect now» (owner's decision 2026-11-30, part 2 of the rep's van): the invoice is posted and the money taken
 * in one step — a receipt for the amount, allocated to the invoice, created and posted in the SAME transaction as
 * the posting, so a refused receipt (closed box, no rights, cheque details missing) leaves the invoice a draft.
 * The rest of the invoice stays on account, and only that rest is held against the customer's credit limit.
 *
 * Where the cash goes: the box asked for; else, for a sale from a rep's van, the van rep's own box (his user's
 * personal default, his custody — the settlement counts it there, whoever entered the sale); else the poster's
 * usual default box. Benchmark: Odoo's van-sales sessions and the DSD apps take payment with the invoice.
 */
@Injectable()
export class SalesInvoiceCollectService {
  constructor(
    private readonly invoices: SalesInvoicesService,
    private readonly payments: PaymentsReceivedService,
  ) {}

  async postAndCollect(
    db: Kysely<TenantDatabase>,
    id: string,
    schema: string,
    actor: { userId: string; permissions: readonly string[] },
    collect: CollectNowInput,
    /** W1: why the user goes past a credit block. */
    creditOverrideReason?: string | null,
  ): Promise<SalesInvoiceWithLines> {
    const draft = await this.invoices.getById(db, id);
    if (collect.amount.currency !== draft.totalAmount.currency) {
      throw new BusinessRuleError(`The invoice is in ${draft.totalAmount.currency}.`, {
        code: 'COLLECT_NOW.CURRENCY',
        params: { currency: draft.totalAmount.currency },
      });
    }
    if (collect.amount.greaterThan(draft.totalAmount)) {
      throw new BusinessRuleError('The amount collected is more than the invoice total.', {
        code: 'COLLECT_NOW.MORE_THAN_TOTAL',
        params: { total: draft.totalAmount.toDecimalString() },
      });
    }

    return withTransaction(db, async (trx) => {
      const posted = await this.invoices.post(
        trx,
        id,
        schema,
        actor.userId,
        { canOverride: actor.permissions.includes('sales.override_credit_limit'), paidNow: collect.amount, overrideReason: creditOverrideReason },
        { permissions: actor.permissions },
      );
      const order = await trx.selectFrom('sales_orders').select('customer_id').where('id', '=', posted.salesOrderId).executeTakeFirst();
      if (!order) throw entityNotFound('SALES_ORDER', posted.salesOrderId);
      const payment = await this.payments.create(
        trx,
        {
          customerId: order.customer_id,
          amount: collect.amount,
          paymentMethod: collect.paymentMethod,
          paymentDate: posted.invoiceDate,
          referenceNumber: collect.referenceNumber ?? null,
          treasuryId: collect.treasuryId ?? (collect.paymentMethod === 'cash' ? await this.vanRepBox(trx, id) : null),
          cheque: collect.cheque ?? null,
          notes: `تحصيل مع الفاتورة ${posted.invoiceNumber}`,
          allocations: [{ salesInvoiceId: id, allocatedAmount: collect.amount }],
          actorUserId: actor.userId,
        },
        actor.permissions,
      );
      await this.payments.post(trx, payment.id, schema, actor.userId);
      return posted;
    });
  }

  /** A van sale's cash box: the van rep's personal default box; null when the invoice is not a van sale. */
  private async vanRepBox(db: Kysely<TenantDatabase>, invoiceId: string): Promise<string | null> {
    const delivery = await db.selectFrom('deliveries').select('warehouse_id').where('source_sales_invoice_id', '=', invoiceId).executeTakeFirst();
    const van = delivery ? await vanByWarehouse(db, delivery.warehouse_id) : null;
    if (!van) return null;
    const rep = await db
      .selectFrom('sales_reps as r')
      .leftJoin('users as u', 'u.id', 'r.user_id')
      .select(['u.default_treasury_id'])
      .where('r.id', '=', van.salesRepId)
      .executeTakeFirst();
    if (!rep?.default_treasury_id) {
      throw new BusinessRuleError(`Rep "${van.salesRepName}" has no box of his own for the van's cash.`, {
        code: 'VAN_SALE.NO_REP_BOX',
        params: { rep: van.salesRepName },
      });
    }
    return rep.default_treasury_id;
  }
}
