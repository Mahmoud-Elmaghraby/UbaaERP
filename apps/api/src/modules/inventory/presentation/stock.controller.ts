import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  stockLevelSchema,
  setReorderPointSchema,
  stockMovementSchema,
  recordStockMovementSchema,
  stockLotSchema,
  expiringLotSchema,
  stockMovementQuerySchema,
  stockAvailabilityQuerySchema,
  type StockAvailabilityQueryDto,
  type StockAvailabilityDto,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
  type StockMovementQueryDto,
  type ExpiringLotDto,
  type StockLevelDto,
  type SetReorderPointDto,
  type StockMovementDto,
  type RecordStockMovementDto,
  type StockLotDto,
} from '@erp-platform/contracts';
import type { StockLevel } from '../domain/stock-level.entity';
import type { StockMovement, StockMovementType } from '../domain/stock-movement.entity';

const MOVEMENT_TYPES: StockMovementType[] = [
  'in',
  'out',
  'transfer_in',
  'transfer_out',
  'adjustment_increase',
  'adjustment_decrease',
];
import type { StockLotWithLevels } from '../domain/stock-lot.entity';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import {
  documentReferenceKey,
  resolveDocumentReferences,
} from '../../../shared/documents/document-reference-reader';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { INVENTORY_PERMISSIONS as P, canViewCosts } from '../../../shared/auth/inventory-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { StockMovementsService } from '../application/services/stock-movements.service';
import { StockAdjustmentsService } from '../application/services/stock-adjustments.service';
import { InventoryEventPublisher } from '../infrastructure/events/inventory-event-publisher';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { StockAvailabilityChecker, reservedByOrders } from '../../../shared/catalog/stock-availability-checker';

export function stockLevelToDto(level: StockLevel, showCost = true): StockLevelDto {
  return stockLevelSchema.parse({
    id: level.id,
    productVariantId: level.productVariantId,
    locationId: level.locationId,
    warehouseId: level.warehouseId,
    quantityOnHand: level.quantityOnHand,
    reorderPoint: level.reorderPoint,
    averageCost: showCost ? moneyToDto(level.averageCost) : null,
    createdAt: level.createdAt,
    updatedAt: level.updatedAt,
  });
}

function stockLotToDto(lot: StockLotWithLevels, showCost = true): StockLotDto {
  return stockLotSchema.parse({
    id: lot.id,
    productVariantId: lot.productVariantId,
    lotNumber: lot.lotNumber,
    expiryDate: lot.expiryDate,
    unitCost: showCost ? moneyToDto(lot.unitCost) : null,
    createdAt: lot.createdAt,
    updatedAt: lot.updatedAt,
    levels: lot.levels.map((level) => ({
      id: level.id,
      stockLotId: level.stockLotId,
      locationId: level.locationId,
      warehouseId: level.warehouseId,
      quantityOnHand: level.quantityOnHand,
      createdAt: level.createdAt,
      updatedAt: level.updatedAt,
    })),
  });
}

function stockMovementToDto(movement: StockMovement, showCost = true): StockMovementDto {
  return stockMovementSchema.parse({
    id: movement.id,
    productVariantId: movement.productVariantId,
    locationId: movement.locationId,
    warehouseId: movement.warehouseId,
    movementType: movement.movementType,
    quantity: movement.quantity,
    unitCost: showCost && movement.unitCost ? moneyToDto(movement.unitCost) : null,
    resultingAverageCost: showCost ? moneyToDto(movement.resultingAverageCost) : null,
    referenceType: movement.referenceType,
    referenceId: movement.referenceId,
    relatedMovementId: movement.relatedMovementId,
    stockLotId: movement.stockLotId,
    notes: movement.notes,
    createdBy: movement.createdBy,
    createdAt: movement.createdAt,
    movementDate: movement.movementDate,
  });
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(P.stockView)
@AuditedByEvents('reorder points and manual movements publish inventory events')
@Controller('stock')
export class StockController {
  constructor(
    private readonly service: StockMovementsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: InventoryEventPublisher,
    private readonly adjustments: StockAdjustmentsService,
    private readonly availability: StockAvailabilityChecker,
  ) {}

  @Get('levels')
  async listStockLevels(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query('warehouseId') warehouseId?: string,
    @Query('locationId') locationId?: string,
    @Query('productVariantId') productVariantId?: string,
    @Query('productId') productId?: string,
    @Query('belowReorderPoint') belowReorderPoint?: string,
  ): Promise<StockLevelDto[]> {
    const db = this.connections.getClient(schema);
    const levels = await this.service.listStockLevels(db, { warehouseId, locationId, productVariantId, productId, belowReorderPoint: belowReorderPoint === 'true' });
    const showCost = canViewCosts(user.permissions);
    const reserved = await this.reservedOnDefaultLocations(db, levels);
    return levels.map((level) => {
      const dto = stockLevelToDto(level, showCost);
      const held = reserved.get(`${level.locationId}|${level.productVariantId}`);
      return held === undefined ? dto : { ...dto, reserved: held };
    });
  }

  /**
   * Gaps #93 / #35: on hand, about to leave, reserved by confirmed sales orders and available, per item of one
   * warehouse — the order form shows it per line. Read by sales users too.
   */
  @Get('availability')
  @RequirePermissions()
  @RequireAnyPermission(P.stockView, 'sales.view', 'pos.use')
  async getAvailability(
    @CurrentTenantSchema() schema: string,
    @Query(new ZodValidationPipe(stockAvailabilityQuerySchema)) query: StockAvailabilityQueryDto,
  ): Promise<StockAvailabilityDto[]> {
    const db = this.connections.getClient(schema);
    const result = await this.availability.availability(db, query.warehouseId, query.variantIds, { excludeOrderId: query.excludeOrderId });
    return [...result].map(([productVariantId, entry]) => ({ productVariantId, ...entry }));
  }

  /** What confirmed sales orders reserve, keyed "<DEFAULT location id>|<variant id>" (the sellable rows only). */
  private async reservedOnDefaultLocations(db: Kysely<TenantDatabase>, levels: StockLevel[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const warehouseIds = [...new Set(levels.map((level) => level.warehouseId))];
    if (warehouseIds.length === 0) return out;
    const defaults = await db
      .selectFrom('warehouse_locations')
      .select(['id', 'warehouse_id'])
      .where('warehouse_id', 'in', warehouseIds)
      .where('code', '=', 'DEFAULT')
      .execute();
    for (const location of defaults) {
      const variantIds = [...new Set(levels.filter((level) => level.locationId === location.id).map((level) => level.productVariantId))];
      if (variantIds.length === 0) continue;
      const reserved = await reservedByOrders(db, location.warehouse_id, variantIds);
      for (const variantId of variantIds) out.set(`${location.id}|${variantId}`, Math.round((reserved.get(variantId) ?? 0) * 10_000) / 10_000);
    }
    return out;
  }

  /** Read by sales/purchase users too — the delivery form lets them pick a lot. */
  @Get('lots')
  @RequirePermissions()
  @RequireAnyPermission(P.stockView, 'sales.view', 'pos.use', 'purchases.view')
  async listLots(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query('productVariantId') productVariantId: string,
  ): Promise<StockLotDto[]> {
    const db = this.connections.getClient(schema);
    const lots = await this.service.listLots(db, productVariantId);
    const showCost = canViewCosts(user.permissions);
    return lots.map((lot) => stockLotToDto(lot, showCost));
  }

  /** Near-expiry report: lots on hand expiring within `withinDays` (default 90, max 3650), expired ones included. */
  @Get('expiring-lots')
  async listExpiringLots(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query('withinDays') withinDays?: string,
  ): Promise<ExpiringLotDto[]> {
    const parsed = Number.parseInt(withinDays ?? '', 10);
    const days = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 3650) : 90;
    const db = this.connections.getClient(schema);
    const rows = await this.service.listExpiringLots(db, days);
    const today = new Date();
    const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    return rows.map((row) =>
      expiringLotSchema.parse({
        ...row,
        unitCost: canViewCosts(user.permissions) ? row.unitCost : null,
        daysToExpiry: Math.round(
          (Date.UTC(row.expiryDate.getFullYear(), row.expiryDate.getMonth(), row.expiryDate.getDate()) - todayUtc) /
            86_400_000,
        ),
      }),
    );
  }

  @Patch('levels/:id/reorder-point')
  @RequirePermissions(P.movementsManage)
  async setReorderPoint(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(setReorderPointSchema)) body: SetReorderPointDto,
  ): Promise<StockLevelDto> {
    const db = this.connections.getClient(schema);
    const level = await this.service.setReorderPoint(db, id, body.reorderPoint);
    this.events.publish('stock_level', 'reorder_point_updated', {
      schema,
      entityId: level.id,
      actorUserId: user.sub,
      metadata: { reorderPoint: body.reorderPoint },
    });
    return stockLevelToDto(level);
  }

  /**
   * The movements ledger. With `limit`/`offset`: one page (gap #59) — movement-type tabs with counts, warehouse /
   * location / item / date / branch filters, search by item or notes, the user's branches in SQL (the warehouse's
   * branch). Without: the plain list, every matching movement (`from`/`to`/`types`) — callers always narrow it.
   * Either way costs are hidden without inventory.costs.view and each row's source document is resolved.
   */
  @Get('movements')
  async listMovements(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(stockMovementQuerySchema)) query: StockMovementQueryDto,
  ): Promise<StockMovementDto[] | DocumentPageDto<StockMovementDto>> {
    const db = this.connections.getClient(schema);
    const movementTypes = query.types
      ? (query.types.split(',').filter((type) => MOVEMENT_TYPES.includes(type as StockMovementType)) as StockMovementType[])
      : undefined;
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(
        db,
        { ...documentFiltersOf(query), fromDate: query.fromDate ?? query.from, toDate: query.toDate ?? query.to },
        { warehouseId: query.warehouseId, locationId: query.locationId, productVariantId: query.productVariantId, movementTypes },
        await listScopeOf(db, user),
        paging,
      );
      const items = await this.movementDtos(db, user, page.rows);
      return toDocumentPageDto(
        page,
        items.map((item, i) => ({ ...item, productName: page.rows[i]!.productName, sku: page.rows[i]!.sku })),
        paging,
      );
    }
    const movements = await this.service.list(db, {
      warehouseId: query.warehouseId,
      locationId: query.locationId,
      productVariantId: query.productVariantId,
      fromDate: query.fromDate ?? query.from,
      toDate: query.toDate ?? query.to,
      movementTypes,
    });
    return this.movementDtos(db, user, movements);
  }

  /** DTOs with costs hidden without inventory.costs.view and each movement's document number / party resolved. */
  private async movementDtos(db: Kysely<TenantDatabase>, user: JwtAccessPayload, movements: StockMovement[]): Promise<StockMovementDto[]> {
    const showCost = canViewCosts(user.permissions);
    const references = await resolveDocumentReferences(db, movements);
    return movements.map((movement) => {
      const info =
        movement.referenceType && movement.referenceId
          ? references.get(documentReferenceKey(movement.referenceType, movement.referenceId))
          : undefined;
      return {
        ...stockMovementToDto(movement, showCost),
        referenceNumber: info?.number ?? null,
        partyName: info?.partyName ?? null,
      };
    });
  }

  @Post('movements')
  @RequirePermissions(P.movementsManage)
  async recordMovement(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(recordStockMovementSchema)) body: RecordStockMovementDto,
  ): Promise<StockMovementDto> {
    const db = this.connections.getClient(schema);
    // Every manual change is a numbered, posted stock adjustment (ADJ-) with a journal entry.
    const { movement } = await this.adjustments.quick(
      db,
      { ...body, unitCost: body.unitCost ? moneyFromDto(body.unitCost) : undefined },
      { schema, userId: user.sub },
    );
    this.events.publish('stock_movement', 'recorded', {
      schema,
      entityId: movement.id,
      actorUserId: user.sub,
      metadata: { movementType: movement.movementType, quantity: movement.quantity },
    });
    return stockMovementToDto(movement, canViewCosts(user.permissions));
  }
}
