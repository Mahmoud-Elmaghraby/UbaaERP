import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { LANDED_COST_REPOSITORY, type LandedCostRepository } from '../ports/landed-cost.repository';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import { STOCK_MOVEMENT_REPOSITORY, type StockMovementRepository } from '../ports/stock-movement.repository';
import { STOCK_LEVEL_REPOSITORY, type StockLevelRepository } from '../ports/stock-level.repository';
import type { StockMovement } from '../../domain/stock-movement.entity';
import type {
  LandedCost,
  LandedCostAllocation,
  LandedCostAllocationMethod,
  ApplyLandedCostInput,
} from '../../domain/landed-cost.entity';
import { BusinessRuleError } from '../errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { InventoryValuationEventsService, type ValuationEntryInput } from './inventory-valuation-events.service';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { moneyToDto } from '../../presentation/money.mapper';
import { moneyShare } from '../../domain/money-share';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { assertDocumentDate, toIsoDay } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';

/**
 * Landed Cost (master doc §17 competitor research; approved 2026-08-28).
 * Spreads an extra cost (freight, customs, insurance — arriving after the
 * fact) across a set of prior incoming ('in') stock movements. Each
 * movement's share is split by how much of the received goods is still on
 * hand at that location: that part raises the stock value (and so the
 * average cost), the part for goods already sold is expensed to cost of
 * goods sold (inventory completion, item 3 — it used to be refused once
 * any stock had left, or loaded entirely onto the few units left, which
 * overstated them). Quantities never change (a landed cost is valuation
 * only). The outcome goes to Accounting via the outbox
 * ('inventory.landed_cost.posted').
 *
 * Accounting review A2 (migration 0169): a cost made from a posted freight / customs bill line credits that line's
 * own account (Accounting resolves it), so bill and cost net out; linked costs never exceed the line's net. A cost
 * can be voided: its value comes back off the stock still holding it and out of cost of goods sold for the rest.
 */
@Injectable()
export class LandedCostsService {
  constructor(
    @Inject(LANDED_COST_REPOSITORY) private readonly landedCosts: LandedCostRepository,
    @Inject(STOCK_MOVEMENT_REPOSITORY) private readonly movements: StockMovementRepository,
    @Inject(STOCK_LEVEL_REPOSITORY) private readonly stockLevels: StockLevelRepository,
    private readonly outboxWriter: OutboxWriterService,
    // Optional so unit tests that build the service by hand keep working; Nest always provides it.
    @Optional() private readonly valuationEvents?: InventoryValuationEventsService,
  ) {}

  list(db: Kysely<TenantDatabase>): Promise<LandedCost[]> {
    return this.landedCosts.list(db);
  }

  /** One page of the list (gap #59): allocation-method tabs, date, search, cost totals. */
  page(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<LandedCost>> {
    return this.landedCosts.listPage(db, filters, scope, paging);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<LandedCost> {
    const landedCost = await this.landedCosts.findById(db, id);
    if (!landedCost) throw entityNotFound('LANDED_COST', id);
    return landedCost;
  }

  async apply(
    db: Kysely<TenantDatabase>,
    input: ApplyLandedCostInput,
    context?: { schema: string; actorUserId?: string },
  ): Promise<LandedCost> {
    if (!input.totalCost.isPositive()) {
      throw new BusinessRuleError('Landed cost total must be a positive amount.', {
        code: 'LANDED_COST.TOTAL_MUST_BE_POSITIVE',
      });
    }
    if (input.stockMovementIds.length === 0) {
      throw new BusinessRuleError('At least one stock movement must be selected for landed cost allocation.', {
        code: 'LANDED_COST.AT_LEAST_ONE_MOVEMENT_REQUIRED',
      });
    }
    if (new Set(input.stockMovementIds).size !== input.stockMovementIds.length) {
      throw new BusinessRuleError('Duplicate stock movement ids are not allowed in a single landed cost allocation.', {
        code: 'LANDED_COST.DUPLICATE_MOVEMENT_IDS',
      });
    }

    // withTransaction: joins the caller's transaction when there is one.
    return withTransaction(db, async (trx) => {
      if (input.sourcePurchaseInvoiceLineId) await this.assertSourceLine(trx, input.sourcePurchaseInvoiceLineId, input.totalCost);
      const movements = await Promise.all(
        input.stockMovementIds.map((id) => this.fetchEligibleMovement(trx, id)),
      );
      // Revaluing reads and rewrites stock_levels — serialize with every
      // concurrent stock movement on the same variants (see lockVariants).
      await this.stockLevels.lockVariants(
        trx,
        movements.map((movement) => movement.productVariantId),
      );

      const weights = this.computeWeights(movements, input.allocationMethod);
      const amounts = this.splitAmount(input.totalCost, weights);

      const header = await this.landedCosts.createHeader(trx, {
        totalCost: input.totalCost,
        allocationMethod: input.allocationMethod,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        notes: input.notes,
        createdBy: input.createdBy,
        sourcePurchaseInvoiceLineId: input.sourcePurchaseInvoiceLineId ?? null,
      });

      // How much of the selected receipts is still in stock, per (variant,
      // location): the receipts' combined quantity vs what is on hand now.
      const receivedByKey = new Map<string, number>();
      for (const movement of movements) {
        const key = `${movement.productVariantId}|${movement.locationId}`;
        receivedByKey.set(key, (receivedByKey.get(key) ?? 0) + movement.quantity);
      }

      const currency = input.totalCost.currency;
      let toInventory = Money.zero(currency);
      let toCogs = Money.zero(currency);
      const valuationEntries: ValuationEntryInput[] = [];
      const allocations: LandedCostAllocation[] = [];
      for (let i = 0; i < movements.length; i += 1) {
        const movement = movements[i];
        const allocatedAmount = amounts[i];

        const current = await this.stockLevels.findByVariantAndLocation(
          trx,
          movement.productVariantId,
          movement.locationId,
        );
        const onHand = current ? Math.max(current.quantityOnHand, 0) : 0;
        const received = receivedByKey.get(`${movement.productVariantId}|${movement.locationId}`) ?? movement.quantity;
        // The share of the goods still on hand takes the cost into the stock
        // value; the rest was already sold, so its share is cost of goods sold.
        const inStock =
          onHand >= received ? allocatedAmount : moneyShare(allocatedAmount, Math.min(onHand, received), received);
        const expensed = allocatedAmount.subtract(inStock);

        let resultingAverageCost = current?.averageCost ?? Money.zero(currency);
        if (current && onHand > 0 && inStock.isPositive()) {
          if (current.inventoryValue.currency !== currency) {
            throw new BusinessRuleError(
              `Landed cost currency ${currency} differs from the stock valuation currency ` +
                `${current.inventoryValue.currency}.`,
              { code: 'LANDED_COST.CURRENCY_MISMATCH', params: { currency: current.inventoryValue.currency } },
            );
          }
          const inventoryValue = current.inventoryValue.add(inStock);
          resultingAverageCost = inventoryValue.divideByQuantity(current.quantityOnHand);
          await this.stockLevels.upsert(trx, {
            productVariantId: movement.productVariantId,
            locationId: movement.locationId,
            warehouseId: movement.warehouseId,
            quantityOnHand: current.quantityOnHand,
            averageCost: resultingAverageCost,
            inventoryValue,
          });
        }
        toInventory = toInventory.add(inStock);
        toCogs = toCogs.add(expensed);
        // Per variant (migration 0135: its category's inventory / COGS account).
        valuationEntries.push(
          { kind: 'landed_cost_inventory', amount: inStock, productVariantId: movement.productVariantId },
          { kind: 'landed_cost_cogs', amount: expensed, productVariantId: movement.productVariantId },
        );

        const allocation = await this.landedCosts.createAllocation(trx, {
          landedCostId: header.id,
          stockMovementId: movement.id,
          productVariantId: movement.productVariantId,
          locationId: movement.locationId,
          warehouseId: movement.warehouseId,
          allocatedAmount,
          expensedAmount: expensed,
          resultingAverageCost,
          onHandAtApply: onHand,
        });
        allocations.push(allocation);
      }

      if (context) {
        // Same transaction as the revaluation: Accounting posts the extra
        // cost (debit stock / cost of goods sold) and never misses it.
        await this.outboxWriter.write(trx, 'inventory.landed_cost.posted', {
          schema: context.schema,
          entityType: 'landed_cost',
          entityId: header.id,
          action: 'posted',
          actorUserId: context.actorUserId ?? null,
          metadata: {
            referenceType: input.referenceType ?? null,
            referenceId: input.referenceId ?? null,
            sourcePurchaseInvoiceLineId: input.sourcePurchaseInvoiceLineId ?? null,
            currency,
            totalCost: moneyToDto(input.totalCost),
            toInventory: moneyToDto(toInventory),
            toCogs: moneyToDto(toCogs),
          },
          occurredAt: new Date(),
        });
        // The journal entry: Dr Inventory (on hand) + Dr COGS (already sold) / Cr landed-cost clearing.
        await this.valuationEvents?.write(trx, {
          schema: context.schema,
          actorUserId: context.actorUserId ?? null,
          sourceType: 'landed_cost',
          sourceId: header.id,
          documentNumber: null,
          description: header.notes ? `مصاريف شراء إضافية — ${header.notes}` : 'مصاريف شراء إضافية',
          entries: valuationEntries,
        });
      }

      // Re-read: the response carries the source bill (number, id) the header alone doesn't.
      return header.sourcePurchaseInvoiceLineId ? this.getById(trx, header.id) : { ...header, allocations };
    });
  }

  /**
   * Voids a landed cost (accounting review A2): per allocation, the share that went into stock comes back off the
   * stock value in proportion to what is still on hand of the quantity held when it was spread (rows from before
   * migration 0169: what is on hand now), never below zero; the rest — sold since, or expensed at the time — comes
   * back out of cost of goods sold. The reversing entry is dated `date` (default today).
   */
  async void(
    db: Kysely<TenantDatabase>,
    id: string,
    input: { reason: string; date?: string | null },
    context: { schema: string; actorUserId?: string },
  ): Promise<LandedCost> {
    const reason = input.reason.trim();
    return withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'landed_costs', [id]);
      const landedCost = await this.getById(trx, id);
      if (landedCost.voided) {
        throw new BusinessRuleError(`Landed cost "${id}" is already voided.`, { code: 'LANDED_COST.ALREADY_VOIDED' });
      }
      const voidDate = input.date ? toIsoDay(input.date) : localIsoDate();
      const appliedDay = toIsoDay(landedCost.createdAt);
      if (voidDate < appliedDay) {
        throw new BusinessRuleError(`The void date ${voidDate} is before the landed cost (${appliedDay}).`, {
          code: 'LANDED_COST.VOID_BEFORE_APPLIED',
          params: { date: voidDate, appliedDate: appliedDay },
        });
      }
      await assertDocumentDate(trx, voidDate, { future: true });
      await this.stockLevels.lockVariants(trx, landedCost.allocations.map((a) => a.productVariantId));

      const currency = landedCost.totalCost.currency;
      const valuationEntries: ValuationEntryInput[] = [];
      for (const allocation of landedCost.allocations) {
        const inStockAtApply = allocation.allocatedAmount.subtract(allocation.expensedAmount);
        const current = await this.stockLevels.findByVariantAndLocation(trx, allocation.productVariantId, allocation.locationId);
        const onHandNow = current ? Math.max(current.quantityOnHand, 0) : 0;
        const heldAtApply = allocation.onHandAtApply ?? onHandNow;
        let fromStock = inStockAtApply.isPositive() && heldAtApply > 0 && onHandNow > 0
          ? moneyShare(inStockAtApply, Math.min(onHandNow, heldAtApply), heldAtApply)
          : Money.zero(currency);
        if (current && fromStock.isPositive()) {
          // Never take the stock value below zero.
          if (fromStock.toMinorUnits() > current.inventoryValue.toMinorUnits()) {
            fromStock = current.inventoryValue.isPositive() ? current.inventoryValue : Money.zero(currency);
          }
          const inventoryValue = current.inventoryValue.subtract(fromStock);
          await this.stockLevels.upsert(trx, {
            productVariantId: allocation.productVariantId,
            locationId: allocation.locationId,
            warehouseId: allocation.warehouseId,
            quantityOnHand: current.quantityOnHand,
            averageCost: current.quantityOnHand > 0 ? inventoryValue.divideByQuantity(current.quantityOnHand) : current.averageCost,
            inventoryValue,
          });
        }
        const fromCogs = allocation.allocatedAmount.subtract(fromStock);
        // Signed: the same kinds as the cost itself, negative — Accounting swaps the sides.
        valuationEntries.push(
          { kind: 'landed_cost_inventory', amount: Money.zero(currency).subtract(fromStock), productVariantId: allocation.productVariantId },
          { kind: 'landed_cost_cogs', amount: Money.zero(currency).subtract(fromCogs), productVariantId: allocation.productVariantId },
        );
      }

      const marked = await this.landedCosts.markVoided(trx, id, { date: voidDate, reason, by: context.actorUserId ?? null });
      if (!marked) throw new BusinessRuleError(`Landed cost "${id}" is already voided.`, { code: 'LANDED_COST.ALREADY_VOIDED' });
      await this.outboxWriter.write(trx, 'inventory.landed_cost.voided', {
        schema: context.schema,
        entityType: 'landed_cost',
        entityId: id,
        action: 'voided',
        actorUserId: context.actorUserId ?? null,
        metadata: { reason, date: voidDate, totalCost: moneyToDto(landedCost.totalCost) },
        occurredAt: new Date(),
      });
      await this.valuationEvents?.write(trx, {
        schema: context.schema,
        actorUserId: context.actorUserId ?? null,
        sourceType: 'landed_cost_void',
        sourceId: id,
        documentNumber: null,
        entryDate: voidDate,
        description: `إلغاء مصاريف شراء إضافية — ${reason}`,
        entries: valuationEntries,
      });
      return this.getById(trx, id);
    });
  }

  /**
   * Posted service lines of purchase invoices a landed cost can come from: their net and what live linked costs
   * took already. Optionally one invoice's lines only.
   */
  async sourceLines(
    db: Kysely<TenantDatabase>,
    filter: { purchaseInvoiceId?: string } = {},
  ): Promise<{ purchaseInvoiceLineId: string; purchaseInvoiceId: string; invoiceNumber: string; productVariantId: string; net: Money; used: Money }[]> {
    let query = db
      .selectFrom('purchase_invoice_lines as l')
      .innerJoin('purchase_invoices as i', 'i.id', 'l.purchase_invoice_id')
      .innerJoin('product_variants as v', 'v.id', 'l.product_variant_id')
      .innerJoin('products as p', 'p.id', 'v.product_id')
      .select(['l.id', 'l.purchase_invoice_id', 'i.invoice_number', 'l.product_variant_id', 'l.net_amount', 'l.unit_price_amount', 'l.quantity_invoiced', 'l.unit_price_currency'])
      .select((eb) =>
        eb
          .selectFrom('landed_costs as c')
          .select((sub) => sub.fn.coalesce(sub.fn.sum<string>('c.total_cost_amount'), sub.val('0')).as('used'))
          .whereRef('c.source_purchase_invoice_line_id', '=', 'l.id')
          .where('c.voided_at', 'is', null)
          .as('used'),
      )
      .where('i.status', '=', 'posted')
      .where('i.voided_at', 'is', null)
      .where('p.item_type', '=', 'service');
    if (filter.purchaseInvoiceId) query = query.where('l.purchase_invoice_id', '=', filter.purchaseInvoiceId);
    const rows = await query.orderBy('i.created_at', 'desc').orderBy('l.created_at').limit(500).execute();
    return rows.map((row) => ({
      purchaseInvoiceLineId: row.id,
      purchaseInvoiceId: row.purchase_invoice_id,
      invoiceNumber: row.invoice_number,
      productVariantId: row.product_variant_id,
      net: lineNetOf(row),
      used: Money.fromMinorUnits(BigInt(row.used ?? '0'), row.unit_price_currency),
    }));
  }

  /**
   * Whether an unlinked cost has its own clearing account (accounting settings); false = it would credit purchase
   * expense (55), which nets out only if the freight bill was booked there — the apply screen warns (A2).
   */
  async clearingAccountConfigured(db: Kysely<TenantDatabase>): Promise<boolean> {
    const row = await db.selectFrom('accounting_settings').select('landed_cost_clearing_account_id').executeTakeFirst();
    return !!row?.landed_cost_clearing_account_id;
  }

  /** The source bill line: posted, a service item, same currency, and the total within what linked costs left. */
  private async assertSourceLine(trx: Kysely<TenantDatabase>, lineId: string, total: Money): Promise<void> {
    // Two costs from one line at once: the second waits here and sees the first.
    await lockRowsForUpdate(trx, 'purchase_invoice_lines', [lineId]);
    const line = await this.sourceLine(trx, lineId);
    if (!line) {
      throw new BusinessRuleError('The bill line must be a service line of a posted, not cancelled purchase invoice.', {
        code: 'LANDED_COST.SOURCE_LINE_NOT_ELIGIBLE',
      });
    }
    if (line.net.currency !== total.currency) {
      throw new BusinessRuleError(`The bill line is in ${line.net.currency}; the landed cost is in ${total.currency}.`, {
        code: 'LANDED_COST.SOURCE_LINE_CURRENCY',
        params: { currency: line.net.currency },
      });
    }
    const remaining = line.net.subtract(line.used);
    if (total.toMinorUnits() > remaining.toMinorUnits()) {
      throw new BusinessRuleError(`Only ${remaining.toMinorUnits()} of the bill line is left to spread.`, {
        code: 'LANDED_COST.EXCEEDS_SOURCE_LINE',
        params: { remaining: remaining.toString(), invoiceNumber: line.invoiceNumber },
      });
    }
  }

  /** One eligible source line (none = not a service line of a posted, live bill) with what live costs took. */
  private async sourceLine(
    trx: Kysely<TenantDatabase>,
    lineId: string,
  ): Promise<{ invoiceNumber: string; net: Money; used: Money } | undefined> {
    const row = await trx
      .selectFrom('purchase_invoice_lines as l')
      .innerJoin('purchase_invoices as i', 'i.id', 'l.purchase_invoice_id')
      .innerJoin('product_variants as v', 'v.id', 'l.product_variant_id')
      .innerJoin('products as p', 'p.id', 'v.product_id')
      .select(['l.id', 'i.invoice_number', 'l.net_amount', 'l.unit_price_amount', 'l.quantity_invoiced', 'l.unit_price_currency'])
      .where('l.id', '=', lineId)
      .where('i.status', '=', 'posted')
      .where('i.voided_at', 'is', null)
      .where('p.item_type', '=', 'service')
      .executeTakeFirst();
    if (!row) return undefined;
    const used = await trx
      .selectFrom('landed_costs')
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('total_cost_amount'), eb.val('0')).as('used'))
      .where('source_purchase_invoice_line_id', '=', lineId)
      .where('voided_at', 'is', null)
      .executeTakeFirst();
    return {
      invoiceNumber: row.invoice_number,
      net: lineNetOf(row),
      used: Money.fromMinorUnits(BigInt(used?.used ?? '0'), row.unit_price_currency),
    };
  }

  private async fetchEligibleMovement(trx: Kysely<TenantDatabase>, id: string): Promise<StockMovement> {
    const movement = await this.movements.findById(trx, id);
    if (!movement) throw entityNotFound('STOCK_MOVEMENT', id);
    if (movement.movementType !== 'in') {
      throw new BusinessRuleError(
        `Landed cost can only be applied to incoming ("in") stock movements; movement "${id}" is "${movement.movementType}".`,
        { code: 'LANDED_COST.MOVEMENT_NOT_INCOMING', params: { id, movementType: movement.movementType } },
      );
    }
    if (!movement.unitCost) {
      throw new BusinessRuleError(
        `Stock movement "${id}" has no recorded unit cost to weight the allocation by.`,
        { code: 'LANDED_COST.MOVEMENT_MISSING_UNIT_COST', params: { id } },
      );
    }
    return movement;
  }

  private computeWeights(movements: StockMovement[], method: LandedCostAllocationMethod): number[] {
    return movements.map((movement) => {
      if (method === 'by_quantity') return movement.quantity;
      // by_value: quantity × unit cost (minor units) — proportion only, so float precision here is fine.
      return movement.quantity * Number((movement.unitCost as Money).toMinorUnits());
    });
  }

  /** Proportionally splits `totalCost` by `weights`, with the last share absorbing the rounding remainder so the parts always sum exactly to the whole. */
  private splitAmount(totalCost: Money, weights: number[]): Money[] {
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    if (totalWeight <= 0) {
      throw new BusinessRuleError(
        'Cannot allocate a landed cost across movements whose combined quantity/value is zero.',
        { code: 'LANDED_COST.ZERO_TOTAL_WEIGHT' },
      );
    }

    const totalMinorUnits = totalCost.toMinorUnits();
    const shares: bigint[] = [];
    let allocated = 0n;
    for (let i = 0; i < weights.length; i += 1) {
      if (i === weights.length - 1) {
        shares.push(totalMinorUnits - allocated);
      } else {
        const share = BigInt(Math.round((Number(totalMinorUnits) * weights[i]) / totalWeight));
        shares.push(share);
        allocated += share;
      }
    }

    if (shares.some((share) => share <= 0n)) {
      throw new BusinessRuleError(
        'The landed cost total is too small to split across all selected movements — each line must receive a positive amount.',
        { code: 'LANDED_COST.TOTAL_TOO_SMALL_TO_SPLIT' },
      );
    }

    return shares.map((minorUnits) => Money.fromMinorUnits(minorUnits, totalCost.currency));
  }
}

/** A purchase invoice line's net (lines before migration 0092 have none: unit price × quantity). */
function lineNetOf(row: { net_amount: string | null; unit_price_amount: string; quantity_invoiced: string; unit_price_currency: string }): Money {
  return row.net_amount !== null
    ? Money.fromMinorUnits(BigInt(row.net_amount), row.unit_price_currency)
    : Money.fromMinorUnits(BigInt(row.unit_price_amount), row.unit_price_currency).multiplyByQuantity(Number(row.quantity_invoiced));
}
