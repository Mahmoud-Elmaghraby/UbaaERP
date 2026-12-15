import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import { Money } from '@erp-platform/shared-kernel';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import { StockMovementsService } from '../../application/services/stock-movements.service';
import {
  WAREHOUSE_LOCATION_REPOSITORY,
  type WarehouseLocationRepository,
} from '../../application/ports/warehouse-location.repository';
import { DEFAULT_LOCATION_CODE } from '../../domain/warehouse-location.entity';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { moneyToDto } from '../../presentation/money.mapper';

interface DeliveryConfirmedLine {
  /** Absent on events written before 2026-12-15. */
  deliveryLineId?: string;
  productVariantId: string;
  quantity: number;
  /** Lots picked on the delivery line (migration 0077); empty/absent = automatic FEFO. */
  lots?: { lotNumber: string; quantity: number }[];
  /**
   * The lots are the FEFO plan Sales wrote at confirm, not lots a user picked: they are taken first, and when one
   * ran out in between (another document took it before the outbox got here) the rest comes from the next FEFO lot.
   */
  lotsAuto?: boolean;
}

interface DeliveryConfirmedMetadata {
  salesOrderId: string;
  warehouseId: string;
  /** YYYY-MM-DD (absent on events written before 2026-11-17). */
  deliveryDate?: string | null;
  lines: DeliveryConfirmedLine[];
}

/**
 * Decreases stock when Sales confirms a delivery — the Event Bus
 * integration point CLAUDE.md §2.6 requires, Sales' first cross-module
 * side effect (sales-module-status.md, Stage 4). Structurally identical
 * to PurchaseReturnStockListener (same directory): resolve the
 * warehouse's default location, record one cost-free 'out' movement per
 * line via StockMovementsService — no import of anything from the sales
 * module, only the event payload shape (DeliveryConfirmedMetadata) is
 * the contract, matching every other cross-module listener in this
 * codebase.
 *
 * No unitCost is passed: 'out' movements always use the location's
 * current weighted-average cost (StockMovementsService.OutgoingParams),
 * which is also why delivery_lines (migration 0044) carries no
 * unit_cost column in the first place — there is nothing to carry
 * across from the sales order.
 *
 * Known limitation, explicitly not solved here: for a lot/serial-tracked
 * product, this uses the default FIFO-by-expiry lot selection (no lotId
 * given) rather than a caller-chosen lot — same accepted scope
 * boundary as GoodsReceiptStockListener/PurchaseReturnStockListener.
 *
 * Reliability (inventory audit 2026-10, C3/H1): delivered via the Outbox
 * (DeliveriesService.confirm()); all lines plus the COGS event commit in
 * one transaction, an already-applied delivery is skipped, and failures
 * are rethrown so the dispatcher retries (then leaves a failed outbox row
 * after MAX_ATTEMPTS) instead of being logged and forgotten.
 */
@Injectable()
export class DeliveryStockListener {
  private readonly logger = new Logger(DeliveryStockListener.name);

  constructor(
    private readonly stockMovements: StockMovementsService,
    @Inject(WAREHOUSE_LOCATION_REPOSITORY) private readonly locations: WarehouseLocationRepository,
    private readonly connections: TenantConnectionManager,
    private readonly outboxWriter: OutboxWriterService,
  ) {}

  /**
   * Records the stock decrease AND, in the SAME (nested, savepoint)
   * transaction, writes a new Outbox-backed 'inventory.stock_consumption.
   * recorded' event carrying the actual cost consumed — Accounting's
   * Stage 6 COGS auto-posting listener is the consumer (CLAUDE.md §10 —
   * step 5). This is genuinely financial data (it becomes a COGS journal
   * entry), so unlike the plain stock movements themselves it needs
   * Outbox's atomicity: either the movement AND its cost fact both
   * commit, or neither does — see OutboxWriterService's own comment for
   * why passing the SAME trx is the entire mechanism.
   *
   * Each 'out' StockMovementsService.recordMovement() call returns its
   * own unitCost — always the location's current weighted-average cost
   * for an outgoing movement (StockMovementsService.applyOutgoing) — so
   * no separate valuation lookup is needed here; the cost is simply read
   * back off the movements this same handler already has to create.
   *
   * Until 2026-10 this handler opened db.transaction() and then called
   * recordMovement(trx), which itself called trx.transaction() — Kysely
   * rejects that outright, and the outer try/catch swallowed the error,
   * so confirmed deliveries never decreased stock nor posted COGS.
   * recordMovement() now joins the caller's transaction (withTransaction)
   * and this handler rethrows, so a failure is retried by the outbox.
   */
  @OnOutboxEvent('sales.delivery.confirmed')
  async handle(payload: DomainEventPayload): Promise<void> {
    const metadata = payload.metadata as unknown as DeliveryConfirmedMetadata | undefined;
    if (!metadata || !metadata.lines || metadata.lines.length === 0) {
      this.logger.warn(`Received 'sales.delivery.confirmed' with no usable line metadata — ignoring.`);
      return;
    }

    const db = this.connections.getClient(payload.schema);

    try {
      const warehouseLocations = await this.locations.listByWarehouseId(db, metadata.warehouseId);
      const defaultLocation = warehouseLocations.find((location) => location.code === DEFAULT_LOCATION_CODE);
      if (!defaultLocation) {
        throw new Error(`Warehouse "${metadata.warehouseId}" has no default location — cannot ship stock.`);
      }

      // withTransaction, not db.transaction(): recordMovement() joins this
      // same transaction, so all lines AND the cost event commit together.
      await withTransaction(db, async (trx) => {
        await this.stockMovements.lockVariants(
          trx,
          metadata.lines.map((line) => line.productVariantId),
        );
        if (await this.stockMovements.hasMovementsForReference(trx, 'delivery', payload.entityId)) {
          this.logger.warn(`Delivery "${payload.entityId}" was already applied to stock — skipping redelivery.`);
          return;
        }

        // Service items appear on documents but never move stock.
        const stockItems = await this.stockMovements.stockItemVariantIds(
          trx,
          metadata.lines.map((line) => line.productVariantId),
        );
        const stockLines = metadata.lines.filter((line) => stockItems.has(line.productVariantId));
        // Tracked items leave lot by lot: the lots picked on the line, or
        // FEFO — never an expired lot (selling expired medicine/feed is
        // what lot tracking exists to prevent). All lines are planned and
        // recorded in one pass (W4, the same batched path as transfers since
        // W3): a later line sees the lots an earlier one took, and the
        // costing is the one recordMovement() would apply line by line.
        // System-planned lots are a preference, not a demand: confirm() checks and plans them but holds nothing, so a
        // transfer or another delivery can empty one before this runs. Hand-picked lots stay exact (refused if short).
        // One after the other: every query here runs on the transaction's single connection.
        const autoLotIds: (Map<string, string> | null)[] = [];
        for (const line of stockLines) {
          autoLotIds.push(
            line.lotsAuto && line.lots?.length
              ? await this.stockMovements.lotIdsByNumber(trx, line.productVariantId, line.lots.map((lot) => lot.lotNumber))
              : null,
          );
        }
        const plans = await this.stockMovements.planOutgoingLotsMany(
          trx,
          stockLines.map((line, index) => {
            const preferred = autoLotIds[index];
            return {
              productVariantId: line.productVariantId,
              locationId: defaultLocation.id,
              quantity: line.quantity,
              ...(preferred
                ? { preferredLotIds: line.lots!.flatMap((lot) => preferred.get(lot.lotNumber) ?? []) }
                : { requested: line.lots }),
              blockExpired: true,
            };
          }),
        );
        await this.reportReplannedLots(trx, payload, stockLines, plans);
        const movements = await this.stockMovements.recordTransferLegs(
          trx,
          stockLines.flatMap((line, index) =>
            (plans[index] ?? [{ lotId: null, quantity: line.quantity }]).map((piece) => ({
              direction: 'out' as const,
              outgoingType: 'out' as const,
              productVariantId: line.productVariantId,
              locationId: defaultLocation.id,
              quantity: piece.quantity,
              lotId: piece.lotId,
              referenceType: 'delivery',
              referenceId: payload.entityId,
              movementDate: metadata.deliveryDate ?? null,
            })),
          ),
        );

        const currency = movements.find((m) => m.unitCost)?.unitCost?.currency;
        if (!currency) {
          this.logger.warn(
            `Delivery "${payload.entityId}" recorded stock movement(s) with no unit cost on any line — ` +
              'skipping the COGS event (no valuation to post).',
          );
          return;
        }

        let totalCost = Money.zero(currency);
        const costLines = movements.map((movement) => {
          const unitCost = movement.unitCost ?? Money.zero(currency);
          // The movement's exact value (no unit-cost rounding) — matches what left/entered the stock value.
          const lineCost = movement.totalCost ?? unitCost.multiplyByQuantity(movement.quantity);
          totalCost = totalCost.add(lineCost);
          return {
            productVariantId: movement.productVariantId,
            quantity: movement.quantity,
            unitCost: moneyToDto(unitCost),
            totalCost: moneyToDto(lineCost),
          };
        });

        await this.outboxWriter.write(trx, 'inventory.stock_consumption.recorded', {
          schema: payload.schema,
          entityType: 'stock_consumption',
          entityId: payload.entityId,
          action: 'recorded',
          actorUserId: payload.actorUserId,
          metadata: {
            referenceType: 'delivery',
            referenceId: payload.entityId,
            warehouseId: metadata.warehouseId,
            entryDate: metadata.deliveryDate ?? null,
            currency,
            totalCost: moneyToDto(totalCost),
            lines: costLines,
          },
          occurredAt: new Date(),
        });
      });
    } catch (err) {
      this.logger.error(
        `Failed to apply stock movement(s) for delivery "${payload.entityId}" ` +
          `(tenant schema "${payload.schema}"): ${err instanceof Error ? err.message : String(err)}. ` +
          'Nothing was applied; the outbox will retry.',
      );
      throw err;
    }
  }

  /**
   * When a system-planned line leaves from other lots than Sales wrote on it, tells Sales the lots that really left
   * (same transaction, through the outbox: the delivery's lots must never disagree with the stock).
   */
  private async reportReplannedLots(
    trx: Kysely<TenantDatabase>,
    payload: DomainEventPayload,
    lines: readonly DeliveryConfirmedLine[],
    plans: readonly ({ lotId: string; quantity: number }[] | null)[],
  ): Promise<void> {
    const changed: { deliveryLineId: string; lots: { lotNumber: string; quantity: number }[] }[] = [];
    const lotNumbers = await this.stockMovements.lotNumbersById(
      trx,
      plans.flatMap((plan, index) => (lines[index]!.lotsAuto && plan ? plan.map((piece) => piece.lotId) : [])),
    );
    lines.forEach((line, index) => {
      const plan = plans[index];
      if (!line.lotsAuto || !line.deliveryLineId || !plan) return;
      const taken = new Map<string, number>();
      for (const piece of plan) {
        const lotNumber = lotNumbers.get(piece.lotId) ?? piece.lotId;
        taken.set(lotNumber, roundQuantity((taken.get(lotNumber) ?? 0) + piece.quantity));
      }
      const before = new Map((line.lots ?? []).map((lot) => [lot.lotNumber, lot.quantity]));
      const same = taken.size === before.size && [...taken].every(([lotNumber, qty]) => Math.abs((before.get(lotNumber) ?? 0) - qty) < 1e-6);
      if (same) return;
      changed.push({ deliveryLineId: line.deliveryLineId, lots: [...taken].map(([lotNumber, quantity]) => ({ lotNumber, quantity })) });
    });
    if (changed.length === 0) return;
    this.logger.warn(
      `Delivery "${payload.entityId}": ${changed.length} line(s) left from other lots than planned at confirm (a planned lot ran out).`,
    );
    await this.outboxWriter.write(trx, 'inventory.delivery_lots.replanned', {
      schema: payload.schema,
      entityType: 'delivery',
      entityId: payload.entityId,
      action: 'replanned',
      actorUserId: payload.actorUserId,
      metadata: { lines: changed },
      occurredAt: new Date(),
    });
  }
}

function roundQuantity(quantity: number): number {
  return Math.round(quantity * 10_000) / 10_000;
}
