import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { entityNotFound, statusChanged } from '../../../../shared/errors/entity-errors';
import { assertDocumentDate, toIsoDay } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import { BusinessRuleError } from '../errors';
import { PURCHASE_INVOICE_REPOSITORY, type PurchaseInvoiceRepository } from '../ports/purchase-invoice.repository';
import { GOODS_RECEIPT_LINE_REPOSITORY, type GoodsReceiptLineRepository } from '../ports/goods-receipt-line.repository';
import type { PurchaseInvoice } from '../../domain/purchase-invoice.entity';
import { GoodsReceiptsService } from './goods-receipts.service';
import { PurchaseReturnsService } from './purchase-returns.service';
import { readPurchaseInvoiceBalances } from './purchase-invoice-balances';

/**
 * إلغاء فاتورة شراء مرحّلة (gap #69, migration 0144) — Wafeq-style: the invoice is never deleted
 * or reset to draft. Cancelling it confirms a FULL purchase return of the goods its own receipt
 * brought in (direct invoicing); the return's debit note cancels what we owe. Every effect goes
 * through the existing return → debit note path: stock out at cost, inventory value, payables,
 * input VAT. The invoice keeps status 'posted' (netted to zero) and records the cancellation.
 *
 * Refused unless all of it can be undone cleanly:
 *  - the invoice is posted, not already cancelled, and nothing was paid / credited on it;
 *  - it brought its own goods in (an invoice for a separate receipt is corrected by a return);
 *  - no return was made against its receipt yet, no landed cost was spread on it;
 *  - all its goods are still in stock (checked by the return's own stock check at confirm).
 * One transaction: either the whole return + debit note + mark happen, or nothing does.
 */
@Injectable()
export class PurchaseInvoiceVoidService {
  constructor(
    @Inject(PURCHASE_INVOICE_REPOSITORY) private readonly invoices: PurchaseInvoiceRepository,
    @Inject(GOODS_RECEIPT_LINE_REPOSITORY) private readonly receiptLines: GoodsReceiptLineRepository,
    private readonly goodsReceipts: GoodsReceiptsService,
    private readonly returns: PurchaseReturnsService,
  ) {}

  async void(
    db: Kysely<TenantDatabase>,
    id: string,
    input: { reason: string; date?: string | null },
    ctx: { schema: string; actorUserId: string | null },
  ): Promise<PurchaseInvoice> {
    const reason = input.reason.trim();
    return withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'purchase_invoices', [id]);
      const invoice = await this.invoices.findById(trx, id);
      if (!invoice) throw entityNotFound('PURCHASE_INVOICE', id);
      if (invoice.status !== 'posted' || invoice.voided) {
        throw new BusinessRuleError(`Only a posted purchase invoice can be cancelled (status "${invoice.status}").`, {
          code: 'PURCHASE_INVOICE.NOT_VOIDABLE',
          params: { number: invoice.invoiceNumber, status: invoice.voided ? 'voided' : invoice.status },
        });
      }
      const voidDate = input.date ? toIsoDay(input.date) : localIsoDate();
      const invoiceDay = toIsoDay(invoice.invoiceDate ?? invoice.createdAt);
      if (voidDate < invoiceDay) {
        throw new BusinessRuleError(`The cancel date ${voidDate} is before the invoice date ${invoiceDay}.`, {
          code: 'PURCHASE_INVOICE.VOID_BEFORE_INVOICE',
          params: { date: voidDate, invoiceDate: invoiceDay },
        });
      }
      await assertDocumentDate(trx, voidDate, { future: true });

      // Nothing paid or credited: payments / financial notes have to be voided first.
      const balance = (await readPurchaseInvoiceBalances(trx, [invoice.purchaseOrderId])).get(id);
      if (balance && (!balance.paid.isZero() || !balance.debited.isZero())) {
        throw new BusinessRuleError(`Invoice ${invoice.invoiceNumber} has payments or debit notes on it.`, {
          code: 'PURCHASE_INVOICE.VOID_HAS_SETTLEMENTS',
          params: { number: invoice.invoiceNumber },
        });
      }

      // A landed cost spread from one of its lines (migration 0169) credits that line's account: void it first.
      const linkedCost = await trx
        .selectFrom('landed_costs as c')
        .innerJoin('purchase_invoice_lines as l', 'l.id', 'c.source_purchase_invoice_line_id')
        .select('c.id')
        .where('l.purchase_invoice_id', '=', id)
        .where('c.voided_at', 'is', null)
        .executeTakeFirst();
      if (linkedCost) {
        throw new BusinessRuleError(`Invoice ${invoice.invoiceNumber} was spread as a landed cost — void that first.`, {
          code: 'PURCHASE_INVOICE.VOID_HAS_LINKED_LANDED_COST',
          params: { number: invoice.invoiceNumber },
        });
      }

      const receipts = (await this.goodsReceipts.listMadeByInvoice(trx, id)).filter((r) => r.status === 'confirmed');
      if (receipts.length === 0) {
        throw new BusinessRuleError(`Invoice ${invoice.invoiceNumber} did not bring goods in by itself — return them from their receipt.`, {
          code: 'PURCHASE_INVOICE.VOID_NOT_DIRECT',
          params: { number: invoice.invoiceNumber },
        });
      }
      const receiptIds = receipts.map((r) => r.id);
      // Any live return with a line on these receipts (a return may span several receipts, gap #72).
      const earlierReturn = await trx
        .selectFrom('purchase_returns as r')
        .innerJoin('purchase_return_lines as l', 'l.purchase_return_id', 'r.id')
        .innerJoin('goods_receipt_lines as g', 'g.id', 'l.goods_receipt_line_id')
        .select('r.return_number')
        .where('g.goods_receipt_id', 'in', receiptIds)
        .where('r.status', '!=', 'cancelled')
        .executeTakeFirst();
      if (earlierReturn) {
        throw new BusinessRuleError(`Goods of invoice ${invoice.invoiceNumber} were already returned (${earlierReturn.return_number}).`, {
          code: 'PURCHASE_INVOICE.VOID_HAS_RETURNS',
          params: { number: invoice.invoiceNumber, returnNumber: earlierReturn.return_number },
        });
      }
      const landed = await trx
        .selectFrom('landed_cost_allocations as a')
        .innerJoin('stock_movements as m', 'm.id', 'a.stock_movement_id')
        .select('a.id')
        .where('m.reference_type', '=', 'goods_receipt')
        .where('m.reference_id', 'in', receiptIds)
        .executeTakeFirst();
      if (landed) {
        throw new BusinessRuleError(`Landed costs were spread on invoice ${invoice.invoiceNumber}'s goods.`, {
          code: 'PURCHASE_INVOICE.VOID_HAS_LANDED_COSTS',
          params: { number: invoice.invoiceNumber },
        });
      }

      // The full return of each receipt, confirmed now: stock check, stock out and debit note.
      for (const receipt of receipts) {
        const lines = await this.receiptLines.listByGoodsReceiptId(trx, receipt.id);
        const purchaseReturn = await this.returns.createFromReceiptLines(trx, {
          goodsReceiptId: receipt.id,
          returnDate: voidDate,
          notes: `إلغاء الفاتورة ${invoice.invoiceNumber}: ${reason}`,
          lines: lines.map((line) => ({ goodsReceiptLineId: line.id, quantityReturned: line.quantityReceived, reason })),
        });
        await this.returns.confirm(trx, purchaseReturn.id, ctx.schema, ctx.actorUserId);
      }

      const marked = await trx
        .updateTable('purchase_invoices')
        .set({ void_date: voidDate, void_reason: reason, voided_at: new Date(), voided_by: ctx.actorUserId, updated_at: new Date() })
        .where('id', '=', id)
        .where('void_date', 'is', null)
        .executeTakeFirst();
      if (Number(marked.numUpdatedRows) !== 1) throw statusChanged('PURCHASE_INVOICE', id);
      return (await this.invoices.findById(trx, id))!;
    });
  }
}
