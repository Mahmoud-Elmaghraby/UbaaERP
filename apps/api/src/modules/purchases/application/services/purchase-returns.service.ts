import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import { PURCHASE_RETURN_REPOSITORY, type PurchaseReturnRepository } from '../ports/purchase-return.repository';
import {
  PURCHASE_RETURN_LINE_REPOSITORY,
  type PurchaseReturnLineRepository,
} from '../ports/purchase-return-line.repository';
import { GOODS_RECEIPT_REPOSITORY, type GoodsReceiptRepository } from '../ports/goods-receipt.repository';
import {
  GOODS_RECEIPT_LINE_REPOSITORY,
  type GoodsReceiptLineRepository,
} from '../ports/goods-receipt-line.repository';
import {
  allocateReturnLines,
  splitLotsOverPieces,
  type PurchaseReturn,
  type PurchaseReturnWithLines,
  type PurchaseReturnConfirmation,
  type PurchaseReturnStatus,
  type CreatePurchaseReturnInput,
  type CreatePurchaseReturnLineInput,
  type CreatePurchaseReturnFromReceiptLinesInput,
  type ReturnLot,
} from '../../domain/purchase-return.entity';
import type { CreatePurchaseReturnRow } from '../ports/purchase-return.repository';
import type { ReturnSourceFilter } from '../ports/purchase-return-line.repository';
import { PRODUCT_TRACKING_READER, type ProductTrackingReader } from '../ports/product-tracking.reader';
import { ProductUnitResolver } from '../../../../shared/catalog/product-unit-resolver';
import { hasDraftReference } from '../../../../shared/numbering/draft-reference';
import { DAMAGED_LOCATION_CODE } from '../../../../shared/catalog/stock-locations';
import { PurchaseDebitNotesService } from './purchase-debit-notes.service';
import { BusinessRuleError, NotFoundError } from '../errors';
import { entityNotFound, statusChanged } from '../../../../shared/errors/entity-errors';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import type { GoodsReceipt, GoodsReceiptLine } from '../../domain/goods-receipt.entity';
import { findQuantityExcess, inLineUnit, toBaseQuantity } from './quantity-limits';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { StockAvailabilityChecker } from '../../../../shared/catalog/stock-availability-checker';
import { CurrencyRateReader } from '../../../../shared/catalog/currency-rate-reader';
import { valueInTenantCurrency } from './goods-receipts.service';
import { assertStockDocumentDate } from '../../../../shared/time/stock-document-date';

/**
 * Records goods physically sent back to a supplier after a confirmed
 * goods receipt (master doc §10, step 3 — Purchases, Stage 6; the
 * second approved research-pass addition). Scoped to the physical
 * return only, not a financial debit note — see
 * claude/purchases-module-status.md's Stage 6 write-up.
 *
 * Same two-step shape as Goods Receipts: create() persists a 'draft'
 * return, already validated against how much of the referenced goods
 * receipt lines can still be returned, but with no stock effect.
 * confirm() is the one-way door that writes (via the Outbox) the
 * integration event PurchaseReturnStockListener (in the inventory
 * module) consumes to actually decrease stock — never a direct call
 * into Inventory (CLAUDE.md §2.6).
 *
 * Deliberately does NOT touch the parent purchase order's
 * partially_received/fully_received status — that status reflects what
 * was received (a historical fact), not "received minus returned".
 * Reopening that state machine on a return is a real design option but
 * out of scope here; flagged in the status doc, not silently decided.
 */
@Injectable()
export class PurchaseReturnsService {
  constructor(
    @Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: PurchaseReturnRepository,
    @Inject(PURCHASE_RETURN_LINE_REPOSITORY) private readonly lines: PurchaseReturnLineRepository,
    @Inject(GOODS_RECEIPT_REPOSITORY) private readonly goodsReceipts: GoodsReceiptRepository,
    @Inject(GOODS_RECEIPT_LINE_REPOSITORY) private readonly goodsReceiptLines: GoodsReceiptLineRepository,
    private readonly numberingSequences: NumberingSequencesService,
    private readonly outboxWriter: OutboxWriterService,
    private readonly stockChecker: StockAvailabilityChecker,
    private readonly debitNotes: PurchaseDebitNotesService,
    private readonly unitResolver: ProductUnitResolver,
    @Inject(PRODUCT_TRACKING_READER) private readonly tracking: ProductTrackingReader,
  ) {}

  /** Plain read helper (no dependencies) — not injected, so the wiring is unchanged. */
  private readonly currencyRates = new CurrencyRateReader();

  /** One page of the list (gap #59), filtered and scoped in SQL. */
  page(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<PurchaseReturn & { receiptNumber: string; supplierName: string; currency: string | null; totalMinorUnits: string | null }>> {
    return this.returns.listPage(db, filters, scope, page);
  }

  list(db: Kysely<TenantDatabase>): Promise<PurchaseReturn[]> {
    return this.returns.list(db);
  }

  listByGoodsReceiptId(db: Kysely<TenantDatabase>, goodsReceiptId: string): Promise<PurchaseReturn[]> {
    return this.returns.listByGoodsReceiptId(db, goodsReceiptId);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseReturnWithLines> {
    const purchaseReturn = await this.returns.findById(db, id);
    if (!purchaseReturn) throw entityNotFound('PURCHASE_RETURN', id);
    const lines = await this.lines.listByPurchaseReturnId(db, id);
    return { ...purchaseReturn, lines };
  }

  /**
   * A new draft return (gap #72): items and quantities from one supplier out of one warehouse, each spread over the
   * receipts it can come from (newest first). The draft carries a temporary reference; its number comes at confirm.
   */
  async create(db: Kysely<TenantDatabase>, input: CreatePurchaseReturnInput): Promise<PurchaseReturnWithLines> {
    if (input.lines.length === 0) {
      throw new BusinessRuleError('A purchase return must have at least one line.', { code: 'PURCHASE_RETURN.AT_LEAST_ONE_LINE_REQUIRED' });
    }
    return withTransaction(db, async (trx) => {
      const header = await this.resolveHeader(trx, input);
      const lines = await this.planLines(trx, header, input.lines);
      const purchaseReturn = await this.returns.create(trx, {
        ...this.headerRow(header, input, lines),
        returnNumber: await this.returns.nextDraftNumber(trx),
      });
      return { ...purchaseReturn, lines: await this.writeLines(trx, purchaseReturn.id, lines) };
    });
  }

  /** Edits a draft, sent whole as on create (gap #72): header and lines are replaced, its reference is kept. */
  async update(db: Kysely<TenantDatabase>, id: string, input: CreatePurchaseReturnInput): Promise<PurchaseReturnWithLines> {
    if (input.lines.length === 0) {
      throw new BusinessRuleError('A purchase return must have at least one line.', { code: 'PURCHASE_RETURN.AT_LEAST_ONE_LINE_REQUIRED' });
    }
    return withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'purchase_returns', [id]);
      const current = await this.returns.findById(trx, id);
      if (!current) throw entityNotFound('PURCHASE_RETURN', id);
      if (current.status !== 'draft') {
        throw new BusinessRuleError(`Purchase return "${id}" is "${current.status}" and can no longer be edited.`, {
          code: 'PURCHASE_RETURN.NOT_EDITABLE',
          params: { id, status: current.status },
        });
      }
      const header = await this.resolveHeader(trx, input);
      const lines = await this.planLines(trx, header, input.lines);
      await this.lines.deleteByPurchaseReturnId(trx, id);
      const updated = await this.returns.updateDraft(trx, id, this.headerRow(header, input, lines));
      if (!updated) throw statusChanged('PURCHASE_RETURN', id);
      return { ...updated, lines: await this.writeLines(trx, id, lines) };
    });
  }

  /**
   * Exactly these lines of one receipt — the full return a purchase invoice cancel makes (#69). Kept apart from
   * create(): it must return each receipt line as received, not spread items over the supplier's receipts.
   */
  async createFromReceiptLines(db: Kysely<TenantDatabase>, input: CreatePurchaseReturnFromReceiptLinesInput): Promise<PurchaseReturnWithLines> {
    return withTransaction(db, async (trx) => {
      const header = await this.resolveHeader(trx, { goodsReceiptId: input.goodsReceiptId, lines: [] });
      const receiptLines = await this.goodsReceiptLines.listByGoodsReceiptId(trx, input.goodsReceiptId);
      const byId = new Map(receiptLines.map((line) => [line.id, line]));
      const lines: PlannedLine[] = input.lines.map((line) => {
        const receiptLine = byId.get(line.goodsReceiptLineId);
        if (!receiptLine) {
          throw new NotFoundError(`Goods receipt line "${line.goodsReceiptLineId}" was not found on goods receipt "${input.goodsReceiptId}".`, {
            code: 'PURCHASE_RETURN.RECEIPT_LINE_NOT_FOUND',
            params: { lineId: line.goodsReceiptLineId, goodsReceiptId: input.goodsReceiptId },
          });
        }
        return {
          goodsReceiptLineId: receiptLine.id,
          goodsReceiptId: input.goodsReceiptId,
          productVariantId: receiptLine.productVariantId,
          quantityReturned: line.quantityReturned,
          unitOfMeasureId: receiptLine.unitOfMeasureId,
          unitFactor: receiptLine.unitFactor,
          reason: line.reason ?? null,
          notes: line.notes ?? null,
          lots: [],
        };
      });
      await this.assertWithinReceived(trx, receiptLines, lines.map((line) => ({ goodsReceiptLineId: line.goodsReceiptLineId, quantityReturned: line.quantityReturned, unitFactor: line.unitFactor })));
      const purchaseReturn = await this.returns.create(trx, {
        ...this.headerRow(header, { returnDate: input.returnDate, notes: input.notes }, lines),
        returnNumber: await this.returns.nextDraftNumber(trx),
      });
      return { ...purchaseReturn, lines: await this.writeLines(trx, purchaseReturn.id, lines) };
    });
  }

  /**
   * What can still be returned, per item (gap #72): the new-return page's hints and its "from invoice" prefill.
   * Same sources the allocation uses: the supplier's (or the invoice's / receipt's) confirmed receipts in the warehouse.
   */
  async returnable(db: Kysely<TenantDatabase>, input: ReturnableQuery): Promise<ReturnableItem[]> {
    const header = await this.resolveHeader(db, { ...input, lines: [] });
    const sources = await this.lines.listReturnSources(db, this.sourceFilter(header));
    const byVariant = new Map<string, ReturnableItem>();
    for (const source of sources) {
      const item = byVariant.get(source.productVariantId) ?? { productVariantId: source.productVariantId, returnableBase: 0, receivedBase: 0 };
      item.receivedBase = round4(item.receivedBase + source.receivedBase);
      item.returnableBase = round4(item.returnableBase + Math.max(0, source.receivedBase - source.returnedBase));
      byVariant.set(source.productVariantId, item);
    }
    return [...byVariant.values()];
  }

  /** Where the goods come from: the supplier and warehouse, narrowed to an invoice's or a receipt's goods when given. */
  private async resolveHeader(db: Kysely<TenantDatabase>, input: CreatePurchaseReturnInput): Promise<ReturnHeader> {
    const given = [input.supplierId, input.sourcePurchaseInvoiceId, input.goodsReceiptId].filter(Boolean).length;
    if (given === 0) {
      throw new BusinessRuleError('Choose the supplier (or the invoice / receipt) the goods go back to.', { code: 'PURCHASE_RETURN.MISSING_SOURCE' });
    }
    if (given > 1) {
      throw new BusinessRuleError('Give one of supplierId, sourcePurchaseInvoiceId or goodsReceiptId — not several.', { code: 'PURCHASE_RETURN.AMBIGUOUS_SOURCE' });
    }

    if (input.goodsReceiptId) {
      const receipt = await this.goodsReceipts.findById(db, input.goodsReceiptId);
      if (!receipt) throw entityNotFound('GOODS_RECEIPT', input.goodsReceiptId);
      if (receipt.status !== 'confirmed') {
        throw new BusinessRuleError(
          `Goods receipt "${input.goodsReceiptId}" is "${receipt.status}" — only a confirmed goods receipt (one that actually arrived in stock) can have anything returned against it.`,
          { code: 'PURCHASE_RETURN.GOODS_RECEIPT_NOT_CONFIRMED', params: { id: input.goodsReceiptId, status: receipt.status } },
        );
      }
      const order = await db.selectFrom('purchase_orders').select('supplier_id').where('id', '=', receipt.purchaseOrderId).executeTakeFirstOrThrow();
      return { supplierId: order.supplier_id, warehouseId: receipt.warehouseId, goodsReceiptId: receipt.id, sourcePurchaseInvoiceId: null, purchaseOrderId: undefined };
    }

    if (input.sourcePurchaseInvoiceId) {
      const invoice = await db
        .selectFrom('purchase_invoices as i')
        .innerJoin('purchase_orders as o', 'o.id', 'i.purchase_order_id')
        .select(['i.id', 'i.status', 'i.invoice_number', 'i.purchase_order_id', 'o.supplier_id'])
        .where('i.id', '=', input.sourcePurchaseInvoiceId)
        .executeTakeFirst();
      if (!invoice) throw entityNotFound('PURCHASE_INVOICE', input.sourcePurchaseInvoiceId);
      if (invoice.status !== 'posted') {
        throw new BusinessRuleError(`Purchase invoice ${invoice.invoice_number} is "${invoice.status}" — only a posted invoice's goods are returned.`, {
          code: 'PURCHASE_RETURN.INVOICE_NOT_POSTED',
          params: { number: invoice.invoice_number, status: invoice.status },
        });
      }
      let warehouseId = input.warehouseId;
      if (!warehouseId) {
        const warehouses = await db
          .selectFrom('goods_receipts')
          .select('warehouse_id')
          .distinct()
          .where('purchase_order_id', '=', invoice.purchase_order_id)
          .where('status', '=', 'confirmed')
          .execute();
        if (warehouses.length !== 1) {
          throw new BusinessRuleError("This invoice's goods are in several warehouses (or none) — choose the warehouse they leave from.", {
            code: 'PURCHASE_RETURN.WAREHOUSE_REQUIRED',
          });
        }
        warehouseId = warehouses[0]!.warehouse_id;
      }
      return { supplierId: invoice.supplier_id, warehouseId, goodsReceiptId: null, sourcePurchaseInvoiceId: invoice.id, purchaseOrderId: invoice.purchase_order_id };
    }

    if (!input.warehouseId) {
      throw new BusinessRuleError('Choose the warehouse the goods leave from.', { code: 'PURCHASE_RETURN.WAREHOUSE_REQUIRED' });
    }
    const supplier = await db.selectFrom('suppliers').select('id').where('id', '=', input.supplierId!).executeTakeFirst();
    if (!supplier) throw entityNotFound('SUPPLIER', input.supplierId);
    const warehouse = await db.selectFrom('warehouses').select('id').where('id', '=', input.warehouseId).executeTakeFirst();
    if (!warehouse) throw entityNotFound('WAREHOUSE', input.warehouseId);
    return { supplierId: supplier.id, warehouseId: warehouse.id, goodsReceiptId: null, sourcePurchaseInvoiceId: null, purchaseOrderId: undefined };
  }

  private sourceFilter(header: ReturnHeader, productVariantIds?: string[]): ReturnSourceFilter {
    return {
      supplierId: header.supplierId,
      warehouseId: header.warehouseId,
      ...(header.purchaseOrderId ? { purchaseOrderId: header.purchaseOrderId } : {}),
      ...(header.goodsReceiptId ? { goodsReceiptId: header.goodsReceiptId } : {}),
      ...(productVariantIds ? { productVariantIds } : {}),
    };
  }

  /**
   * The user's lines → return lines: units resolved, lots checked, each spread over the receipt lines of its item
   * (newest receipt first) within what they can still return, picked lots split over the pieces.
   */
  private async planLines(db: Kysely<TenantDatabase>, header: ReturnHeader, input: CreatePurchaseReturnLineInput[]): Promise<PlannedLine[]> {
    const resolved = await this.unitResolver.resolve(db, input.map((line) => ({ ...line, unitOfMeasureId: line.unitOfMeasureId ?? null })));
    const tracking = await this.tracking.trackingTypes(db, [...new Set(resolved.map((line) => line.productVariantId))]);
    const lotsByIndex = resolved.map((line, index) =>
      normalizeReturnLots(line.lots ?? [], line.quantity, line.unitFactor, tracking.get(line.productVariantId) ?? 'none', index + 1),
    );

    const sources = await this.lines.listReturnSources(db, this.sourceFilter(header, [...new Set(resolved.map((line) => line.productVariantId))]));
    const result = allocateReturnLines(
      resolved.map((line) => ({ productVariantId: line.productVariantId, baseQuantity: round4(line.quantity * line.unitFactor) })),
      sources.map((source) => ({
        goodsReceiptLineId: source.goodsReceiptLineId,
        goodsReceiptId: source.goodsReceiptId,
        productVariantId: source.productVariantId,
        returnableBase: round4(Math.max(0, source.receivedBase - source.returnedBase)),
      })),
    );
    if (!result.ok) {
      const name = await db
        .selectFrom('product_variants as v')
        .innerJoin('products as p', 'p.id', 'v.product_id')
        .select('p.name')
        .where('v.id', '=', result.productVariantId)
        .executeTakeFirst();
      throw new BusinessRuleError(
        `Only ${result.availableBase} of "${name?.name ?? result.productVariantId}" can be returned to this supplier from this warehouse; ${result.requestedBase} was asked.`,
        {
          code: 'PURCHASE_RETURN.NOT_ENOUGH_RETURNABLE',
          params: { name: name?.name ?? '', requested: result.requestedBase, available: result.availableBase },
        },
      );
    }

    const planned: PlannedLine[] = [];
    for (const [index, line] of resolved.entries()) {
      const pieces = result.allocations.filter((allocation) => allocation.requestIndex === index);
      const quantities = pieces.map((piece) => round4(piece.baseQuantity / line.unitFactor));
      const lots = splitLotsOverPieces(lotsByIndex[index]!, quantities);
      pieces.forEach((piece, pieceIndex) => {
        planned.push({
          goodsReceiptLineId: piece.goodsReceiptLineId,
          goodsReceiptId: piece.goodsReceiptId,
          productVariantId: line.productVariantId,
          quantityReturned: quantities[pieceIndex]!,
          unitOfMeasureId: line.unitOfMeasureId,
          unitFactor: line.unitFactor,
          reason: line.reason ?? null,
          notes: line.notes ?? null,
          lots: lots[pieceIndex]!,
        });
      });
    }
    return planned;
  }

  private headerRow(
    header: ReturnHeader,
    input: Pick<CreatePurchaseReturnInput, 'returnDate' | 'notes' | 'customFields' | 'sourceLocation'>,
    lines: PlannedLine[],
  ): Omit<CreatePurchaseReturnRow, 'returnNumber'> {
    const receipts = new Set(lines.map((line) => line.goodsReceiptId));
    return {
      supplierId: header.supplierId,
      warehouseId: header.warehouseId,
      sourcePurchaseInvoiceId: header.sourcePurchaseInvoiceId,
      sourceLocation: input.sourceLocation ?? 'stock',
      // The one receipt every line comes from, when there is one (the list's receipt column).
      goodsReceiptId: receipts.size === 1 ? [...receipts][0]! : null,
      returnDate: input.returnDate ?? null,
      notes: input.notes ?? null,
      customFields: input.customFields ?? {},
    };
  }

  private async writeLines(trx: Kysely<TenantDatabase>, purchaseReturnId: string, lines: PlannedLine[]) {
    const created = [];
    for (const line of lines) {
      created.push(
        await this.lines.create(trx, purchaseReturnId, {
          goodsReceiptLineId: line.goodsReceiptLineId,
          productVariantId: line.productVariantId,
          quantityReturned: line.quantityReturned,
          reason: line.reason,
          notes: line.notes,
          unitOfMeasureId: line.unitOfMeasureId,
          unitFactor: line.unitFactor,
          lots: line.lots,
        }),
      );
    }
    return created;
  }

  /**
   * The one-way door. Flips the status AND writes the
   * 'purchases.purchase_return.confirmed' integration event to the Outbox
   * in the same transaction (CLAUDE.md §2.7) — mirroring
   * GoodsReceiptsService.confirm(). Inventory's PurchaseReturnStockListener
   * consumes it (never a direct call — CLAUDE.md §2.6). A draft's reference
   * becomes the official number here (gap #72), so a failed or deleted
   * draft never burns one. The lines may come from several receipts of the
   * supplier, all in the return's warehouse.
   */
  async confirm(
    db: Kysely<TenantDatabase>,
    id: string,
    schema: string,
    actorUserId: string | null,
  ): Promise<PurchaseReturnConfirmation> {
    const existing = await this.returns.findById(db, id);
    if (!existing) throw entityNotFound('PURCHASE_RETURN', id);
    if (existing.status !== 'draft') {
      throw new BusinessRuleError(
        `Cannot confirm purchase return "${id}" from its current status "${existing.status}" (expected "draft").`,
        { code: 'PURCHASE_RETURN.NOT_CONFIRMABLE', params: { id, status: existing.status } },
      );
    }

    return withTransaction(db, async (trx) => {
      await assertStockDocumentDate(trx, existing.returnDate);
      await lockRowsForUpdate(trx, 'purchase_returns', [id]);
      const current = await this.returns.findById(trx, id);
      if (!current || current.status !== 'draft') throw statusChanged('PURCHASE_RETURN', id);
      const lines = await this.lines.listByPurchaseReturnId(trx, id);
      // Under a lock on the receipt lines: confirmed returns + this one must
      // stay within what was received — two drafts can't both return the same units.
      const receiptLines = await this.goodsReceiptLines.listByIds(trx, [...new Set(lines.map((line) => line.goodsReceiptLineId))]);
      await lockRowsForUpdate(
        trx,
        'goods_receipt_lines',
        receiptLines.map((line) => line.id),
      );
      await this.assertWithinReceived(
        trx,
        receiptLines,
        lines.map((line) => ({
          goodsReceiptLineId: line.goodsReceiptLineId,
          quantityReturned: line.quantityReturned,
          unitFactor: line.unitFactor,
        })),
      );
      const receiptById = new Map<string, GoodsReceipt>();
      for (const receiptId of new Set(receiptLines.map((line) => line.goodsReceiptId))) {
        const receipt = await this.goodsReceipts.findById(trx, receiptId);
        if (!receipt) throw entityNotFound('GOODS_RECEIPT', receiptId);
        if (receipt.warehouseId !== current.warehouseId) {
          throw new BusinessRuleError(`Goods receipt ${receipt.receiptNumber} is in another warehouse than this return.`, {
            code: 'PURCHASE_RETURN.RECEIPT_WAREHOUSE_MISMATCH',
            params: { receiptNumber: receipt.receiptNumber },
          });
        }
        receiptById.set(receiptId, receipt);
      }
      const toBase = (quantity: number, factor: number) => Math.round(quantity * factor * 10_000) / 10_000;
      // Gap #88: from the damaged location when asked (expired goods going back to the maker), else sellable stock.
      let locationId: string | undefined;
      if (current.sourceLocation === 'damaged') {
        const damaged = await trx
          .selectFrom('warehouse_locations')
          .select('id')
          .where('warehouse_id', '=', current.warehouseId)
          .where('code', '=', DAMAGED_LOCATION_CODE)
          .executeTakeFirst();
        if (!damaged) {
          throw new BusinessRuleError('This warehouse has no damaged / expired goods yet.', { code: 'PURCHASE_RETURN.NO_DAMAGED_STOCK' });
        }
        locationId = damaged.id;
      }
      // Expired stock may go back to the supplier, so expiry is not checked here; picked lots must be in stock.
      await this.stockChecker.assertAvailable(
        trx,
        current.warehouseId,
        lines.map((line) => ({
          productVariantId: line.productVariantId,
          quantity: toBase(line.quantityReturned, line.unitFactor),
          ...(line.lots.length > 0 ? { lots: line.lots.map((lot) => ({ lotNumber: lot.lotNumber, quantity: toBase(lot.quantity, line.unitFactor) })) } : {}),
        })),
        { blockExpired: false, errorCode: 'PURCHASE_RETURN.INSUFFICIENT_STOCK', ...(locationId ? { locationId } : {}) },
      );
      const updated = await this.returns.updateStatus(trx, id, 'confirmed', 'draft');
      if (!updated) throw statusChanged('PURCHASE_RETURN', id);
      if (hasDraftReference(updated.returnNumber)) {
        updated.returnNumber = await this.allocateReturnNumber(trx);
        await this.returns.setReturnNumber(trx, id, updated.returnNumber);
      }

      // What the supplier now owes back for the invoiced part of the return. Issued first: the
      // rest of each line was never invoiced, and Inventory needs to know how much that is.
      const debitNote = await this.debitNotes.issueForReturn(trx, updated, lines, { schema, actorUserId });
      const tenantCurrency = await this.currencyRates.tenantCurrency(trx);
      const receiptLineById = new Map(receiptLines.map((line) => [line.id, line]));

      await this.outboxWriter.write(trx, 'purchases.purchase_return.confirmed', {
        schema,
        entityType: 'purchase_return',
        entityId: updated.id,
        action: 'confirmed',
        actorUserId,
        metadata: {
          goodsReceiptId: updated.goodsReceiptId,
          warehouseId: current.warehouseId,
          // Gap #88: the location the goods leave from (DEFAULT when absent).
          ...(current.sourceLocation === 'damaged' ? { locationCode: DAMAGED_LOCATION_CODE } : {}),
          returnNumber: updated.returnNumber,
          returnDate: updated.returnDate,
          lines: lines.map((line) => {
            // Base units for Inventory (line quantity is in the line's own unit).
            const quantity = toBase(line.quantityReturned, line.unitFactor);
            const receiptLine = receiptLineById.get(line.goodsReceiptLineId);
            return {
              productVariantId: line.productVariantId,
              quantity,
              // The receipt this line came from: its lots go back first when none were picked.
              goodsReceiptId: receiptLine?.goodsReceiptId,
              ...(line.lots.length > 0 ? { lots: line.lots.map((lot) => ({ lotNumber: lot.lotNumber, quantity: toBase(lot.quantity, line.unitFactor) })) } : {}),
              ...uninvoicedPart(
                quantity,
                debitNote?.coveredBaseQuantity.get(line.id) ?? 0,
                receiptLine,
                receiptLine ? (receiptById.get(receiptLine.goodsReceiptId)?.exchangeRate ?? null) : null,
                tenantCurrency,
              ),
            };
          }),
        },
        occurredAt: new Date(),
      });

      return { ...updated, lines, warehouseId: current.warehouseId };
    });
  }

  private async allocateReturnNumber(trx: Kysely<TenantDatabase>): Promise<string> {
    try {
      return (await this.numberingSequences.allocateNext(trx, 'purchase_return', null)).formatted;
    } catch (err) {
      if (err instanceof Error && err.message.includes('No numbering sequence configured')) {
        throw new BusinessRuleError(
          'No numbering sequence configured for purchase returns yet. ' +
            'Create one for document type "purchase_return" via Settings → Numbering Sequences first.',
          { code: 'PURCHASE_RETURN.NO_NUMBERING_SEQUENCE' },
        );
      }
      throw err;
    }
  }

  private async transitionStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    from: PurchaseReturnStatus[],
    to: PurchaseReturnStatus,
  ): Promise<PurchaseReturn> {
    const existing = await this.returns.findById(db, id);
    if (!existing) throw entityNotFound('PURCHASE_RETURN', id);
    if (!from.includes(existing.status)) {
      throw new BusinessRuleError(
        `Cannot move purchase return "${id}" to "${to}" from its current status "${existing.status}" ` +
          `(expected one of: ${from.join(', ')}).`,
        {
          code: 'PURCHASE_RETURN.INVALID_STATUS_TRANSITION',
          params: { id, to, from: existing.status, expected: from.join(', ') },
        },
      );
    }
    const updated = await this.returns.updateStatus(db, id, to, from);
    if (!updated) throw statusChanged('PURCHASE_RETURN', id);
    return updated;
  }

  /** Confirmed returns + these lines must stay within each receipt line's received quantity (base units). */
  private async assertWithinReceived(
    db: Kysely<TenantDatabase>,
    receiptLines: GoodsReceiptLine[],
    requested: Array<{ goodsReceiptLineId: string; quantityReturned: number; unitFactor: number }>,
  ): Promise<void> {
    const returned = await this.lines.sumReturnedBaseQuantityByGoodsReceiptLineIds(db, [
      ...new Set(requested.map((line) => line.goodsReceiptLineId)),
    ]);
    const excess = findQuantityExcess(
      requested.map((line) => ({
        sourceLineId: line.goodsReceiptLineId,
        quantity: line.quantityReturned,
        unitFactor: line.unitFactor,
      })),
      new Map(receiptLines.map((line) => [line.id, toBaseQuantity(line.quantityReceived, line.unitFactor)])),
      returned,
    );
    if (!excess) return;
    const factor = receiptLines.find((line) => line.id === excess.sourceLineId)?.unitFactor ?? 1;
    const params = {
      lineId: excess.sourceLineId,
      quantityReturned: inLineUnit(excess.requestedBase, factor),
      remaining: inLineUnit(excess.remainingBase, factor),
      quantityReceived: inLineUnit(excess.limitBase, factor),
      returned: inLineUnit(excess.usedBase, factor),
    };
    throw new BusinessRuleError(
      `Cannot return ${params.quantityReturned} against goods receipt line "${params.lineId}" — ` +
        `only ${params.remaining} remaining returnable (received ${params.quantityReceived}, already returned ${params.returned}).`,
      { code: 'PURCHASE_RETURN.QUANTITY_EXCEEDS_REMAINING', params },
    );
  }

  cancel(db: Kysely<TenantDatabase>, id: string): Promise<PurchaseReturn> {
    return this.transitionStatus(db, id, ['draft'], 'cancelled');
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const existing = await this.returns.findById(db, id);
    if (!existing) throw entityNotFound('PURCHASE_RETURN', id);
    if (existing.status !== 'draft' && existing.status !== 'cancelled') {
      throw new BusinessRuleError(`Purchase return "${id}" is "${existing.status}" and cannot be deleted.`, {
        code: 'PURCHASE_RETURN.NOT_DELETABLE',
        params: { id, status: existing.status },
      });
    }
    await this.returns.delete(db, id);
  }
}

/**
 * Return before invoicing: the part of a returned line no invoice covers
 * left GRNI at the receipt line's frozen value (receipt unit cost × the
 * receipt's rate), not at today's average cost — so the return must take it
 * out of GRNI at that same value (Inventory books the difference against
 * cost of goods sold). Omitted when everything returned was invoiced, or the
 * receipt's value can't be stated in the tenant currency.
 */
export function uninvoicedPart(
  returnedBase: number,
  coveredBase: number,
  receiptLine: GoodsReceiptLine | undefined,
  receiptRate: string | null,
  tenantCurrency: string,
): { uninvoicedBaseQuantity?: number; uninvoicedReceiptValue?: { amountMinorUnits: string; currency: string } } {
  const uninvoiced = Math.round(Math.max(0, returnedBase - coveredBase) * 10_000) / 10_000;
  if (!receiptLine || uninvoiced <= 0) return {};
  const { totalCost } = valueInTenantCurrency(receiptLine, receiptRate, tenantCurrency);
  if (totalCost.currency !== tenantCurrency) return {};
  const receivedBase = Math.round(receiptLine.quantityReceived * receiptLine.unitFactor * 10_000) / 10_000;
  const value = moneyShare(BigInt(totalCost.amountMinorUnits), uninvoiced, receivedBase);
  return { uninvoicedBaseQuantity: uninvoiced, uninvoicedReceiptValue: { amountMinorUnits: value.toString(), currency: tenantCurrency } };
}

/** minorUnits × part / whole, rounded half away from zero (exact BigInt; quantities to 4 places). */
function moneyShare(minorUnits: bigint, part: number, whole: number): bigint {
  const partScaled = BigInt(Math.round(part * 10_000));
  const wholeScaled = BigInt(Math.round(whole * 10_000));
  if (wholeScaled === 0n) return 0n;
  if (partScaled >= wholeScaled) return minorUnits;
  const negative = minorUnits < 0n;
  const abs = negative ? -minorUnits : minorUnits;
  const rounded = (abs * partScaled * 2n + wholeScaled) / (wholeScaled * 2n);
  return negative ? -rounded : rounded;
}

/** The resolved source of a return: who it goes back to, from where, and what narrows the receipts it draws on. */
interface ReturnHeader {
  supplierId: string;
  warehouseId: string;
  goodsReceiptId: string | null;
  sourcePurchaseInvoiceId: string | null;
  /** A return from an invoice draws on its order's receipts only. */
  purchaseOrderId: string | undefined;
}

/** One return line to write: a share of one receipt line, in the unit the user typed. */
interface PlannedLine {
  goodsReceiptLineId: string;
  goodsReceiptId: string;
  productVariantId: string;
  quantityReturned: number;
  unitOfMeasureId: string | null;
  unitFactor: number;
  reason: string | null;
  notes: string | null;
  lots: ReturnLot[];
}

export interface ReturnableQuery {
  supplierId?: string;
  warehouseId?: string;
  sourcePurchaseInvoiceId?: string;
  goodsReceiptId?: string;
}

export interface ReturnableItem {
  productVariantId: string;
  receivedBase: number;
  returnableBase: number;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Picked lots of one line (line unit): trimmed, merged by number, adding up to the line quantity; serial-tracked
 * items must name their serials, one base unit each (owner's decision 2026-11-29); untracked items carry none.
 * Whether the lots are in stock is checked at confirm.
 */
export function normalizeReturnLots(
  lots: readonly ReturnLot[],
  quantity: number,
  unitFactor: number,
  trackingType: 'none' | 'lot' | 'serial',
  lineNumber: number,
): ReturnLot[] {
  if (trackingType === 'none') {
    if (lots.length > 0) {
      throw new BusinessRuleError('This item is not lot/serial-tracked, so its line must not carry lots.', {
        code: 'PURCHASE_RETURN.LOTS_NOT_TRACKED',
        params: { line: lineNumber },
      });
    }
    return [];
  }
  if (lots.length === 0) {
    if (trackingType === 'serial') {
      throw new BusinessRuleError(`Line ${lineNumber} is serial-tracked — choose the serial numbers going back.`, {
        code: 'PURCHASE_RETURN.SERIALS_REQUIRED',
        params: { line: lineNumber },
      });
    }
    return [];
  }
  const merged = new Map<string, number>();
  for (const lot of lots) {
    const lotNumber = lot.lotNumber.trim();
    if (!lotNumber || !(lot.quantity > 0)) {
      throw new BusinessRuleError(`Line ${lineNumber} has an empty lot.`, { code: 'PURCHASE_RETURN.INVALID_LOT', params: { line: lineNumber } });
    }
    if (trackingType === 'serial' && Math.abs(lot.quantity * unitFactor - 1) > 1e-6) {
      throw new BusinessRuleError(`Serial ${lotNumber} is one unit.`, { code: 'PURCHASE_RETURN.SERIAL_QUANTITY_ONE', params: { lotNumber } });
    }
    merged.set(lotNumber, round4((merged.get(lotNumber) ?? 0) + lot.quantity));
  }
  const total = round4([...merged.values()].reduce((sum, q) => sum + q, 0));
  if (Math.abs(total - quantity) > 1e-6) {
    throw new BusinessRuleError(`The lots picked on line ${lineNumber} add up to ${total}, but its quantity is ${quantity}.`, {
      code: 'PURCHASE_RETURN.LOTS_QUANTITY_MISMATCH',
      params: { line: lineNumber, total, quantity },
    });
  }
  return [...merged.entries()].map(([lotNumber, q]) => ({ lotNumber, quantity: q }));
}
