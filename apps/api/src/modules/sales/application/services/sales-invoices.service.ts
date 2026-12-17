import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { computeDocumentTaxes, toSnapshot, totalsToDto } from '../../../../shared/taxes/document-taxes';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { vanByWarehouse } from '../../../../shared/vans/rep-vans';
import {
  SALES_INVOICE_REPOSITORY,
  type SalesInvoiceRepository,
} from '../ports/sales-invoice.repository';
import {
  SALES_INVOICE_LINE_REPOSITORY,
  type SalesInvoiceLineRepository,
} from '../ports/sales-invoice-line.repository';
import { SALES_ORDER_REPOSITORY, type SalesOrderRepository } from '../ports/sales-order.repository';
import {
  SALES_ORDER_LINE_REPOSITORY,
  type SalesOrderLineRepository,
} from '../ports/sales-order-line.repository';
import { DELIVERY_LINE_REPOSITORY, type DeliveryLineRepository } from '../ports/delivery-line.repository';
import type { CreateDeliveryInput } from '../../domain/delivery.entity';
import { Money } from '@erp-platform/shared-kernel';
import {
  assertSingleCurrency,
  calculateSalesInvoiceTotals,
  lineGrossAmount,
  type SalesInvoice,
  type SalesInvoiceWithLines,
  type CreateSalesInvoiceInput,
} from '../../domain/sales-invoice.entity';
import { distributeOrderTotalAcrossLines, type SalesOrderLine } from '../../domain/sales-order.entity';
import { BusinessRuleError, isPostgresForeignKeyViolation } from '../errors';
import { entityNotFound, statusChanged } from '../../../../shared/errors/entity-errors';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { assertDocumentDate } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { FeatureAvailabilityService } from '../../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { assertCurrencyAllowedForTenant } from '../../../../shared/plans/currency-gate';
import { CustomerCreditService } from './customer-credit.service';
import { SalesLimitsService, type LimitsDocument } from './sales-limits.service';
import type { SalesLimitsCheckDto, SalesOrderInvoiceableDto } from '@erp-platform/contracts';
import { AppSettingsRepository } from '../../../../shared/app-settings/app-settings.repository';
import { SalesOrdersService } from './sales-orders.service';
import { DeliveriesService } from './deliveries.service';
import { resolveSalesRepId } from './sales-reps.service';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';

/**
 * Sales Invoices (master doc §10, step 4 — Sales, Stage 5). This
 * module's first genuinely financial document — direct mirror of
 * PurchaseInvoicesService, down to the Outbox usage. See that class's
 * comment for the full reasoning; not repeated here except where this
 * stage differs.
 *
 * Same two-step shape as every prior Sales document: create() persists
 * a 'draft' invoice, validated against how much of the referenced sales
 * order lines can still be invoiced (partial/advance billing across
 * multiple invoices against one sales order, independent of delivery
 * status — same choice Purchase Invoices made against Goods Receipts).
 * post() is the one-way door, and — like PurchaseInvoicesService.post()
 * — publishing its integration event is NOT the controller's job: it
 * happens inside post()'s own transaction, via OutboxWriterService,
 * because Outbox correctness requires the outbox record and the
 * status-flip write to be atomic (CLAUDE.md §2.7).
 *
 * post() therefore needs `schema` and `actorUserId` as real parameters,
 * same deliberate exception as PurchaseInvoicesService.post(). create()
 * now needs them too — see "Invoice-takeover orchestrator" below.
 *
 * ## Invoice-takeover orchestrator (claude/platform-flexibility-strategy.md)
 *
 * Sales Orders and Deliveries are each independently toggleable
 * (Layer 1 Plan ceiling + Layer 2 tenant self-service — PlanFeatureGuard
 * blocks their own controllers' non-GET methods once disabled). But
 * SalesInvoicesService.create() has always had a hard technical
 * dependency on an existing, confirmed Sales Order (its FK), and Delivery
 * confirmation is where COGS/stock deduction actually happens (Inventory's
 * DeliveryStockListener, never Invoice posting — see PosSalesService's own
 * comment for this same "key finding"). So a tenant that disables Sales
 * Orders and/or Deliveries would otherwise have no way to invoice at all,
 * or would silently skip stock/COGS entirely. create() now closes both
 * gaps, using the exact same proven pattern PosSalesService.checkout()
 * already ships: create the disabled step(s) automatically and
 * invisibly, inside the SAME transaction as the invoice, reusing
 * SalesOrdersService/DeliveriesService's own create()/confirm() methods
 * — no shortcut logic duplicated here, no bypass of Outbox/event wiring.
 *
 * Two independent checks, each only when the caller needs that step:
 * - No salesOrderId given (the "direct" path — customerId + directLines
 *   instead): allowed only when SALES_SALES_ORDERS is NOT effectively
 *   enabled for the tenant (FeatureAvailabilityService — Layer 1 AND
 *   Layer 2 combined, same check PlanFeatureGuard applies from the JWT).
 *   If it IS enabled, this is rejected — a tenant that keeps Sales Orders
 *   on has chosen to require a real one for every sale, and this path
 *   must not let that be routed around.
 * - Whichever Sales Order ends up resolved (given, or just auto-created):
 *   if SALES_DELIVERIES is NOT effectively enabled, a matching Delivery
 *   is auto-created+confirmed covering exactly the quantities THIS
 *   invoice is billing (not the whole order — correct for partial
 *   invoicing over multiple calls against one order) before the invoice
 *   itself is written. If Deliveries IS enabled, behavior is completely
 *   unchanged from before this pass — a real Delivery still has to be
 *   created separately, exactly as today (an accepted, pre-existing risk
 *   profile, not a new one).
 */
@Injectable()
export class SalesInvoicesService {
  constructor(
    @Inject(SALES_INVOICE_REPOSITORY) private readonly invoices: SalesInvoiceRepository,
    @Inject(SALES_INVOICE_LINE_REPOSITORY) private readonly lines: SalesInvoiceLineRepository,
    @Inject(SALES_ORDER_REPOSITORY) private readonly salesOrderRepo: SalesOrderRepository,
    @Inject(SALES_ORDER_LINE_REPOSITORY) private readonly salesOrderLines: SalesOrderLineRepository,
    @Inject(DELIVERY_LINE_REPOSITORY) private readonly deliveryLines: DeliveryLineRepository,
    private readonly numberingSequences: NumberingSequencesService,
    private readonly tenantSettings: TenantSettingsService,
    private readonly outboxWriter: OutboxWriterService,
    private readonly featureAvailability: FeatureAvailabilityService,
    private readonly salesOrdersService: SalesOrdersService,
    private readonly deliveriesService: DeliveriesService,
    private readonly customerCredit: CustomerCreditService,
    private readonly limits: SalesLimitsService,
    private readonly appSettings: AppSettingsRepository,
  ) {}

  /** Ordered / delivered / invoiced per line of a sales order and what is left to invoice (gap #84). */
  async invoiceable(db: Kysely<TenantDatabase>, schema: string, salesOrderId: string): Promise<SalesOrderInvoiceableDto> {
    const order = await this.salesOrderRepo.findById(db, salesOrderId);
    if (!order) throw entityNotFound('SALES_ORDER', salesOrderId);
    const orderLines = await this.salesOrderLines.listBySalesOrderId(db, salesOrderId);
    const ids = orderLines.map((line) => line.id);
    const [policy, delivered, invoiced] = await Promise.all([
      this.invoicePolicy(db, schema),
      this.deliveryLines.sumDeliveredQuantityBySalesOrderLineIds(db, ids),
      this.lines.sumInvoicedQuantityBySalesOrderLineIds(db, ids),
    ]);
    return {
      policy,
      lines: orderLines.map((line) => {
        // Gap #90: a closed order bills only what was delivered of it.
        const cap = policy === 'delivered' || order.closedAt ? (delivered[line.id] ?? 0) : line.quantity;
        return {
          salesOrderLineId: line.id,
          ordered: line.quantity,
          delivered: delivered[line.id] ?? 0,
          invoiced: invoiced[line.id] ?? 0,
          remaining: Math.max(0, cap - (invoiced[line.id] ?? 0)),
        };
      }),
    };
  }

  /** 'delivered' only while Deliveries is on (without it the invoice itself delivers). */
  private async invoicePolicy(db: Kysely<TenantDatabase>, schema: string): Promise<'ordered' | 'delivered'> {
    if (!(await this.featureAvailability.isEnabled(db, schema, FEATURE_KEYS.SALES_DELIVERIES))) return 'ordered';
    return (await this.appSettings.get(db, 'sales.invoicePolicy')) === 'delivered' ? 'delivered' : 'ordered';
  }

  list(db: Kysely<TenantDatabase>): Promise<SalesInvoice[]> {
    return this.invoices.list(db);
  }

  listBySalesOrderId(db: Kysely<TenantDatabase>, salesOrderId: string): Promise<SalesInvoice[]> {
    return this.invoices.listBySalesOrderId(db, salesOrderId);
  }

  /**
   * The sales limits for a draft invoice. Prices are checked here only in direct invoicing (no
   * Sales Orders): with orders on, the order's confirm already checked them. The rep rule always
   * applies.
   */
  async limitsCheck(db: Kysely<TenantDatabase>, id: string, schema: string, permissions: readonly string[]): Promise<SalesLimitsCheckDto> {
    const invoice = await this.invoices.findById(db, id);
    if (!invoice) throw entityNotFound('SALES_INVOICE', id);
    return this.limits.check(db, await this.limitsDocument(db, invoice, schema), permissions);
  }

  private async limitsDocument(db: Kysely<TenantDatabase>, invoice: SalesInvoice, schema: string): Promise<LimitsDocument> {
    const ordersOn = await this.featureAvailability.isEnabled(db, schema, FEATURE_KEYS.SALES_SALES_ORDERS);
    const lines = ordersOn ? [] : await this.lines.listBySalesInvoiceId(db, invoice.id);
    return {
      schema,
      salesRepId: invoice.salesRepId,
      // An invoice line has no discount of its own: its net amount is what the customer pays.
      lines: lines.map((line) => ({
        id: line.id,
        productVariantId: line.productVariantId,
        quantity: 1,
        unitPrice: line.netAmount,
        unitFactor: line.quantityInvoiced * (line.unitFactor || 1),
      })),
    };
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<SalesInvoiceWithLines> {
    const invoice = await this.invoices.findById(db, id);
    if (!invoice) throw entityNotFound('SALES_INVOICE', id);
    const lines = await this.lines.listBySalesInvoiceId(db, id);
    return { ...invoice, lines, ...calculateSalesInvoiceTotals(lines) };
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: CreateSalesInvoiceInput,
    schema: string,
  ): Promise<SalesInvoiceWithLines> {
    const usingDirectPath = input.salesOrderId === undefined;
    if (usingDirectPath) {
      if (!input.customerId || !input.directLines || input.directLines.length === 0) {
        throw new BusinessRuleError(
          'Provide a salesOrderId, or a customerId with at least one directLines entry, to create a sales invoice.',
          { code: 'SALES_INVOICE.MISSING_DIRECT_SOURCE' },
        );
      }
    } else {
      if (input.customerId || input.directLines) {
        throw new BusinessRuleError(
          'Provide either salesOrderId + lines, or customerId + directLines — not both.',
          { code: 'SALES_INVOICE.AMBIGUOUS_SOURCE' },
        );
      }
      if (!input.lines || input.lines.length === 0) {
        throw new BusinessRuleError('A sales invoice must have at least one line.', {
          code: 'SALES_INVOICE.AT_LEAST_ONE_LINE_REQUIRED',
        });
      }
    }

    try {
      return await withTransaction(db, async (trx) => {
        let orderId: string;
        let orderLines: SalesOrderLine[];
        let customerId: string;
        let orderSalesRepId: string | null;
        let resolvedLines: {
          salesOrderLineId: string;
          quantityInvoiced: number;
          unitPrice: Money;
          lineAmount?: Money;
          taxRuleIds?: string[];
          notes: string | null | undefined;
        }[];

        // Migration 0158: a sale from a rep's van is made on the spot, like a POS sale — its own order and its own
        // delivery out of the van, whatever the order / delivery switches say — and it counts for the van's rep.
        const van = usingDirectPath && input.warehouseId ? await vanByWarehouse(trx, input.warehouseId) : null;
        if (van && input.salesRepId !== undefined && input.salesRepId !== van.salesRepId) {
          throw new BusinessRuleError(`A sale from van "${van.warehouseName}" counts for its rep "${van.salesRepName}".`, {
            code: 'VAN_SALE.REP_MISMATCH',
            params: { van: van.warehouseName, rep: van.salesRepName },
          });
        }

        if (usingDirectPath) {
          const salesOrdersEnabled = await this.featureAvailability.isEnabled(
            trx,
            schema,
            FEATURE_KEYS.SALES_SALES_ORDERS,
          );
          if (salesOrdersEnabled && !van) {
            throw new BusinessRuleError(
              'Sales Orders is enabled for this tenant — create a sales order first, then invoice it.',
              { code: 'SALES_INVOICE.SALES_ORDERS_REQUIRED' },
            );
          }

          const order = await this.salesOrdersService.create(
            trx,
            {
              customerId: input.customerId!,
              // The internal order (and so the invoice) belongs to the warehouse's branch.
              branchId: input.warehouseId ? await resolveBranchId(trx, { warehouseId: input.warehouseId }) : null,
              // The internal order carries the invoice's rep (same defaulting); a van sale, the van's rep.
              salesRepId: van ? van.salesRepId : input.salesRepId,
              // Delivered with the invoice: it reserves nothing (migration 0173).
              warehouseId: null,
              lines: input.directLines!.map((line) => ({
                productVariantId: line.productVariantId,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                notes: line.notes ?? null,
                unitOfMeasureId: line.unitOfMeasureId ?? null,
              })),
              customFields: {},
            },
            schema,
          );
          await this.salesOrdersService.confirm(trx, order.id);

          orderId = order.id;
          customerId = order.customerId;
          orderSalesRepId = order.salesRepId;
          orderLines = order.lines;
          resolvedLines = order.lines.map((line, index) => ({
            salesOrderLineId: line.id,
            quantityInvoiced: line.quantity,
            unitPrice: line.unitPrice,
            taxRuleIds: input.directLines![index]?.taxRuleIds,
            notes: input.directLines![index]?.notes ?? undefined,
          }));
        } else {
          const order = await this.salesOrderRepo.findById(trx, input.salesOrderId!);
          if (!order) throw entityNotFound('SALES_ORDER', input.salesOrderId);
          if (order.status === 'draft' || order.status === 'cancelled') {
            throw new BusinessRuleError(
              `Sales order "${input.salesOrderId}" is "${order.status}" — only a confirmed sales order can be invoiced.`,
              { code: 'SALES_INVOICE.SALES_ORDER_NOT_INVOICEABLE', params: { id: input.salesOrderId ?? '', status: order.status } },
            );
          }

          orderId = order.id;
          customerId = order.customerId;
          orderSalesRepId = order.salesRepId;
          orderLines = await this.salesOrderLines.listBySalesOrderId(trx, order.id);
          const orderLineById = new Map(orderLines.map((line) => [line.id, line]));
          for (const line of input.lines!) {
            if (!orderLineById.has(line.salesOrderLineId)) {
              throw new BusinessRuleError(
                `Sales order line "${line.salesOrderLineId}" was not found on sales order "${order.id}".`,
                {
                  code: 'SALES_INVOICE.SALES_ORDER_LINE_NOT_FOUND',
                  params: { lineId: line.salesOrderLineId, salesOrderId: order.id },
                },
              );
            }
          }

          const alreadyInvoiced = await this.lines.sumInvoicedQuantityBySalesOrderLineIds(
            trx,
            input.lines!.map((line) => line.salesOrderLineId),
          );
          // Gap #84: with the 'delivered' policy only what left the warehouse can be billed — and always for an order
          // whose undelivered rest was closed (gap #90).
          if (order.closedAt || (await this.invoicePolicy(trx, schema)) === 'delivered') {
            const delivered = await this.deliveryLines.sumDeliveredQuantityBySalesOrderLineIds(
              trx,
              input.lines!.map((line) => line.salesOrderLineId),
            );
            for (const line of input.lines!) {
              const invoiced = alreadyInvoiced[line.salesOrderLineId] ?? 0;
              const deliveredQty = delivered[line.salesOrderLineId] ?? 0;
              if (line.quantityInvoiced > deliveredQty - invoiced + 1e-9) {
                throw new BusinessRuleError(`Only ${deliveredQty - invoiced} delivered and not yet invoiced.`, {
                  code: 'SALES_INVOICE.QUANTITY_EXCEEDS_DELIVERED',
                  params: { quantityInvoiced: line.quantityInvoiced, remaining: Math.max(0, deliveredQty - invoiced), delivered: deliveredQty, invoiced },
                });
              }
            }
          }
          for (const line of input.lines!) {
            const orderLine = orderLineById.get(line.salesOrderLineId)!;
            const invoiced = alreadyInvoiced[line.salesOrderLineId] ?? 0;
            const remaining = orderLine.quantity - invoiced;
            if (line.quantityInvoiced > remaining) {
              throw new BusinessRuleError(
                `Cannot invoice ${line.quantityInvoiced} against sales order line "${line.salesOrderLineId}" — ` +
                  `only ${remaining} remaining to invoice (ordered ${orderLine.quantity}, already invoiced ${invoiced}).`,
                {
                  code: 'SALES_INVOICE.QUANTITY_EXCEEDS_REMAINING',
                  params: {
                    lineId: line.salesOrderLineId,
                    quantityInvoiced: line.quantityInvoiced,
                    remaining,
                    ordered: orderLine.quantity,
                    invoiced,
                  },
                },
              );
            }
          }

          // Default price = the order line's price AFTER its line and order
          // discounts (the order total spread over its lines), so invoicing an
          // order bills what was agreed, not the list price.
          const discountedLineTotals = distributeOrderTotalAcrossLines(order, orderLines);
          const discountedUnitPrice = new Map(
            orderLines.map((orderLine, index) => [
              orderLine.id,
              discountedLineTotals[index]!.divideByQuantity(orderLine.quantity),
            ]),
          );
          const discountedTotalByLine = new Map(orderLines.map((orderLine, index) => [orderLine.id, discountedLineTotals[index]!]));
          resolvedLines = input.lines!.map((line) => {
            const orderLine = orderLineById.get(line.salesOrderLineId)!;
            // At the default price the amount is the agreed line total's share — never a rounded
            // unit price × quantity, which loses up to quantity × ½ minor unit.
            const defaultAmount =
              line.unitPrice || line.lineAmount
                ? undefined
                : line.quantityInvoiced === orderLine.quantity
                  ? discountedTotalByLine.get(line.salesOrderLineId)!
                  : discountedTotalByLine.get(line.salesOrderLineId)!.multiplyByQuantity(line.quantityInvoiced / orderLine.quantity);
            return {
              salesOrderLineId: line.salesOrderLineId,
              quantityInvoiced: line.quantityInvoiced,
              unitPrice: line.unitPrice ?? discountedUnitPrice.get(line.salesOrderLineId)!,
              lineAmount: line.lineAmount ?? defaultAmount,
              taxRuleIds: line.taxRuleIds,
              notes: line.notes,
            };
          });
        }

        try {
          assertSingleCurrency(resolvedLines);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          throw new BusinessRuleError(message, { code: 'SALES_INVOICE.MULTIPLE_CURRENCIES', params: { reason: message } });
        }

        // Multi-currency gate (claude/multi-currency-strategy.md §9): a
        // line's currency can still differ from the tenant's own here even
        // though the source sales order already passed this same check at
        // its own creation — an existing-order invoice can override a
        // line's unitPrice (see resolvedLines above), so this is re-checked
        // against the FINAL resolved lines, not assumed from the order.
        const invoiceCurrency = resolvedLines[0]!.unitPrice.currency;
        const tenantCurrency = (await this.tenantSettings.get(trx)).currencyCode;
        const multiCurrencyEnabled = await this.featureAvailability.isEnabled(
          trx,
          schema,
          FEATURE_KEYS.MULTI_CURRENCY,
        );
        try {
          assertCurrencyAllowedForTenant(invoiceCurrency, tenantCurrency, multiCurrencyEnabled);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          throw new BusinessRuleError(message, {
            code: 'SALES_INVOICE.MULTI_CURRENCY_DISABLED',
            params: { currency: invoiceCurrency, tenantCurrency },
          });
        }

        let autoDelivery: CreateDeliveryInput | null = null;
        const deliveriesEnabled = await this.featureAvailability.isEnabled(
          trx,
          schema,
          FEATURE_KEYS.SALES_DELIVERIES,
        );
        if (!deliveriesEnabled || van) {
          // Guard against double-delivering: the direct-invoicing path's
          // freshly-created order is always undelivered, but the
          // existing-salesOrderId path can be handed an order that was
          // ALREADY fully (or partially) delivered by something else that
          // isn't gated by this toggle — most notably PosSalesService.
          // checkout(), which always creates+confirms its own Delivery
          // for the whole order regardless of Layer 2 state. Only the
          // portion of each line not yet covered by an existing confirmed
          // delivery gets auto-delivered here.
          const alreadyDelivered = await this.deliveryLines.sumDeliveredQuantityBySalesOrderLineIds(
            trx,
            resolvedLines.map((line) => line.salesOrderLineId),
          );
          const orderLineQuantityById = new Map(orderLines.map((line) => [line.id, line.quantity]));
          const linesToDeliver = resolvedLines
            .map((line) => {
              const orderedQuantity = orderLineQuantityById.get(line.salesOrderLineId) ?? line.quantityInvoiced;
              const delivered = alreadyDelivered[line.salesOrderLineId] ?? 0;
              const remaining = Math.max(0, orderedQuantity - delivered);
              return {
                salesOrderLineId: line.salesOrderLineId,
                quantityDelivered: Math.min(line.quantityInvoiced, remaining),
              };
            })
            .filter((line) => line.quantityDelivered > 0);

          if (linesToDeliver.length > 0) {
            if (!input.warehouseId) {
              throw new BusinessRuleError(
                'Deliveries is disabled for this tenant, so this invoice must record the stock movement a ' +
                  'Delivery normally would — provide a warehouseId.',
                { code: 'SALES_INVOICE.WAREHOUSE_REQUIRED' },
              );
            }
            // Made after the invoice (it points at it), as a draft: stock
            // leaves when the invoice is posted, never for a cancelled draft.
            autoDelivery = {
              salesOrderId: orderId,
              warehouseId: input.warehouseId,
              deliveryDate: input.invoiceDate ?? null,
              lines: linesToDeliver.map((line) => ({ ...line, notes: null })),
              customFields: {},
            };
          }
        }

        const orderLineById = new Map(orderLines.map((line) => [line.id, line]));
        const allocated = await this.numberingSequences.allocateNext(trx, 'sales_invoice', null);

        const pricesIncludeTax = input.pricesIncludeTax ?? false;
        const customer = await trx
          .selectFrom('customers')
          .select(['withholding_tax_rule_id', 'sales_rep_id'])
          .where('id', '=', customerId)
          .executeTakeFirst();
        const lineTaxes = await computeDocumentTaxes(trx, {
          scope: 'sales',
          partyWithholdingRuleId:
            input.applyCustomerWithholding === false ? null : (customer?.withholding_tax_rule_id ?? null),
          pricesIncludeTax,
          lines: resolvedLines.map((line) => ({
            productVariantId: orderLineById.get(line.salesOrderLineId)!.productVariantId,
            amountMinor: (line.lineAmount ?? line.unitPrice.multiplyByQuantity(line.quantityInvoiced)).toMinorUnits(),
            taxRuleIds: line.taxRuleIds,
          })),
        });

        const invoice = await this.invoices.create(trx, {
          invoiceNumber: allocated.formatted,
          salesOrderId: orderId,
          invoiceDate: input.invoiceDate ?? null,
          dueDate: input.dueDate ?? null,
          notes: input.notes ?? null,
          customFields: input.customFields ?? {},
          pricesIncludeTax,
          salesChannelId: input.salesChannelId ?? null,
          externalReference: input.externalReference ?? null,
          // As given, else the order's rep, else the customer's default (migration 0110).
          salesRepId: van ? van.salesRepId : await resolveSalesRepId(trx, input.salesRepId, orderSalesRepId ?? customer?.sales_rep_id ?? null),
        });

        const createdLines = [];
        for (const [index, line] of resolvedLines.entries()) {
          const orderLine = orderLineById.get(line.salesOrderLineId)!;
          const taxes = lineTaxes[index]!;
          createdLines.push(
            await this.lines.create(trx, invoice.id, {
              salesOrderLineId: line.salesOrderLineId,
              productVariantId: orderLine.productVariantId,
              quantityInvoiced: line.quantityInvoiced,
              unitPrice: line.unitPrice,
              netAmount: Money.fromMinorUnits(taxes.net, line.unitPrice.currency),
              taxes: toSnapshot(taxes.taxes),
              notes: line.notes ?? null,
              unitOfMeasureId: orderLine.unitOfMeasureId,
              unitFactor: orderLine.unitFactor,
            }),
          );
        }

        if (autoDelivery) {
          await this.deliveriesService.create(trx, { ...autoDelivery, sourceSalesInvoiceId: invoice.id });
        }

        return { ...invoice, lines: createdLines, ...calculateSalesInvoiceTotals(createdLines) };
      });
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new BusinessRuleError('The given sales order, sales order line, customer, or warehouse does not exist.', {
          code: 'SALES_INVOICE.SOURCE_NOT_FOUND',
        });
      }
      if (err instanceof Error && err.message.includes('No numbering sequence configured')) {
        throw new BusinessRuleError(
          'No numbering sequence configured for sales invoices yet. ' +
            'Create one for document type "sales_invoice" via Settings → Numbering Sequences first.',
          { code: 'SALES_INVOICE.NO_NUMBERING_SEQUENCE' },
        );
      }
      throw err;
    }
  }

  /**
   * The one-way door, and the reason this stage needs the (already
   * globally available) Outbox. In one DB transaction: flips the
   * invoice to 'posted', then writes the outbox record for
   * 'sales.sales_invoice.posted' — atomically, via OutboxWriterService,
   * using the SAME `trx`. Nothing is published on the plain Event Bus
   * here; OutboxDispatcherService (shared/outbox/) picks the row up on
   * its own schedule and does that. This is also the eventual trigger
   * point for the ETA e-invoice submission engine (not built here —
   * claude/sales-einvoice-spike.md §6).
   */
  async post(
    db: Kysely<TenantDatabase>,
    id: string,
    schema: string,
    actorUserId: string | null,
    /** Passed by the controller only (a user posting) — POS sales are paid in full and skip it. */
    creditCheck?: {
      canOverride: boolean;
      /** «Collect now» (migration 0158): only the unpaid rest uses credit. */
      paidNow?: Money;
      /** W1: why the user goes past a credit block. */
      overrideReason?: string | null;
    },
    /** Passed by the controller only: the settings hub's sales limits. */
    limits?: { permissions: readonly string[] },
  ): Promise<SalesInvoiceWithLines> {
    const existing = await this.invoices.findById(db, id);
    if (!existing) throw entityNotFound('SALES_INVOICE', id);
    if (existing.status !== 'draft') {
      throw new BusinessRuleError(
        `Cannot post sales invoice "${id}" from its current status "${existing.status}" (expected "draft").`,
        { code: 'SALES_INVOICE.NOT_POSTABLE', params: { id, status: existing.status } },
      );
    }

    const lines = await this.lines.listBySalesInvoiceId(db, id);
    if (lines.length === 0) {
      throw new BusinessRuleError(`Sales invoice "${id}" has no lines and cannot be posted.`, {
        code: 'SALES_INVOICE.NO_LINES',
        params: { id },
      });
    }
    const totals = calculateSalesInvoiceTotals(lines);
    if (limits) await this.limits.assert(db, await this.limitsDocument(db, existing, schema), limits.permissions);

    return withTransaction(db, async (trx) => {
      // W1: checked inside the transaction, the customer row locked, so two postings can't both pass on the old balance.
      if (creditCheck) {
        const order = await this.salesOrderRepo.findById(trx, existing.salesOrderId);
        const onCredit = creditCheck.paidNow ? totals.totalAmount.subtract(creditCheck.paidNow) : totals.totalAmount;
        if (order && onCredit.isPositive()) {
          await this.customerCredit.assertWithinLimit(trx, order.customerId, onCredit, {
            canOverride: creditCheck.canOverride,
            overrideReason: creditCheck.overrideReason,
            excludeOrderId: order.id,
            audit: { schema, actorUserId, documentType: 'sales_invoice', documentId: id },
          });
        }
      }
      // A date inside a closed accounting period never posts (empty date = today).
      await assertDocumentDate(trx, existing.invoiceDate);
      // Direct invoicing: the goods leave stock now, with the invoice
      // (a shortage stops the posting, the draft stays as it was).
      for (const delivery of await this.deliveriesService.listMadeByInvoice(trx, id)) {
        if (delivery.status === 'draft') await this.deliveriesService.confirm(trx, delivery.id, schema, actorUserId);
      }
      // Re-checked under a lock: two drafts on the same order line can't both post past the ordered quantity.
      await this.assertWithinOrderedQuantity(trx, lines);
      const updated = await this.invoices.updateStatus(trx, id, 'posted', 'draft');
      if (!updated) throw statusChanged('SALES_INVOICE', id);
      if (!updated.invoiceDate) {
        // The ledger, statements and exchange differences all date the invoice by this.
        const today = localIsoDate();
        await trx.updateTable('sales_invoices').set({ invoice_date: today }).where('id', '=', id).execute();
        updated.invoiceDate = today;
      }

      // List price × quantity per line — Accounting posts revenue gross when the tenant wants (migration 0135).
      const orderLineById = new Map((await this.salesOrderLines.listBySalesOrderId(trx, updated.salesOrderId)).map((l) => [l.id, l]));
      await this.outboxWriter.write(trx, 'sales.sales_invoice.posted', {
        schema,
        entityType: 'sales_invoice',
        entityId: id,
        action: 'posted',
        actorUserId,
        metadata: {
          salesOrderId: updated.salesOrderId,
          invoiceNumber: updated.invoiceNumber,
          invoiceDate: updated.invoiceDate,
          // net / table tax / VAT / withholding / total — Accounting splits revenue and taxes on these.
          ...totalsToDto(totals),
          lines: lines.map((line) => ({
            productVariantId: line.productVariantId,
            quantity: line.quantityInvoiced,
            unitPrice: { amountMinorUnits: line.unitPrice.toMinorUnits().toString(), currency: line.unitPrice.currency },
            netAmount: { amountMinorUnits: line.netAmount.toMinorUnits().toString(), currency: line.netAmount.currency },
            grossAmount: moneyDto(
              lineGrossAmount(line.netAmount, orderLineById.get(line.salesOrderLineId), line.quantityInvoiced, updated.pricesIncludeTax),
            ),
            taxes: line.taxes,
          })),
        },
        occurredAt: new Date(),
      });

      return { ...updated, lines, ...totals };
    });
  }

  async cancel(db: Kysely<TenantDatabase>, id: string): Promise<SalesInvoice> {
    const existing = await this.invoices.findById(db, id);
    if (!existing) throw entityNotFound('SALES_INVOICE', id);
    if (existing.status !== 'draft') {
      throw new BusinessRuleError(
        `Cannot cancel sales invoice "${id}" from its current status "${existing.status}" (expected "draft") — ` +
          'a posted invoice is a ledger-worthy fact; reversing one needs a real accounting reversal, not a plain cancel.',
        { code: 'SALES_INVOICE.NOT_CANCELLABLE', params: { id, status: existing.status } },
      );
    }
    return withTransaction(db, async (trx) => {
      const updated = await this.invoices.updateStatus(trx, id, 'cancelled', 'draft');
      if (!updated) throw statusChanged('SALES_INVOICE', id);
      await this.dropOwnDeliveries(trx, id, 'cancel');
      return updated;
    });
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const existing = await this.invoices.findById(db, id);
    if (!existing) throw entityNotFound('SALES_INVOICE', id);
    if (existing.status !== 'draft' && existing.status !== 'cancelled') {
      throw new BusinessRuleError(`Sales invoice "${id}" is "${existing.status}" and cannot be deleted.`, {
        code: 'SALES_INVOICE.NOT_DELETABLE',
        params: { id, status: existing.status },
      });
    }
    await withTransaction(db, async (trx) => {
      await this.dropOwnDeliveries(trx, id, 'delete');
      await this.invoices.delete(trx, id);
    });
  }

  private async assertWithinOrderedQuantity(
    trx: Kysely<TenantDatabase>,
    lines: Array<{ salesOrderLineId: string; quantityInvoiced: number }>,
  ): Promise<void> {
    const orderLineIds = lines.map((line) => line.salesOrderLineId);
    await lockRowsForUpdate(trx, 'sales_order_lines', orderLineIds);
    const ordered = await trx.selectFrom('sales_order_lines').select(['id', 'quantity']).where('id', 'in', orderLineIds).execute();
    const posted = await this.lines.sumInvoicedQuantityBySalesOrderLineIds(trx, orderLineIds);
    const thisInvoice = new Map<string, number>();
    for (const line of lines) thisInvoice.set(line.salesOrderLineId, (thisInvoice.get(line.salesOrderLineId) ?? 0) + line.quantityInvoiced);
    for (const row of ordered) {
      const invoiced = posted[row.id] ?? 0;
      const quantity = thisInvoice.get(row.id) ?? 0;
      if (invoiced + quantity > Number(row.quantity)) {
        throw new BusinessRuleError(
          `Cannot invoice ${quantity} against sales order line "${row.id}" — only ${Number(row.quantity) - invoiced} remaining.`,
          {
            code: 'SALES_INVOICE.QUANTITY_EXCEEDS_REMAINING',
            params: { lineId: row.id, quantityInvoiced: quantity, remaining: Number(row.quantity) - invoiced, ordered: Number(row.quantity), invoiced },
          },
        );
      }
    }
  }

  /** The draft delivery a direct invoice made for itself goes with it (cancelled, or deleted with a deleted invoice). */
  private async dropOwnDeliveries(trx: Kysely<TenantDatabase>, invoiceId: string, mode: 'cancel' | 'delete'): Promise<void> {
    for (const delivery of await this.deliveriesService.listMadeByInvoice(trx, invoiceId)) {
      if (delivery.status === 'draft') await this.deliveriesService.cancel(trx, delivery.id);
      if (mode === 'delete' && delivery.status !== 'confirmed') await this.deliveriesService.delete(trx, delivery.id);
    }
  }
}

function moneyDto(money: Money): { amountMinorUnits: string; currency: string } {
  return { amountMinorUnits: money.toMinorUnits().toString(), currency: money.currency };
}
