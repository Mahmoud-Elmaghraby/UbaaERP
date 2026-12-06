import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  createStockTransferSchema,
  inTransitValueSchema,
  receiveStockTransferSchema,
  stockTransferQuerySchema,
  stockTransferSchema,
  stockTransferWithLinesSchema,
  transfersAwaitingReceiptSchema,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
  type StockTransferQueryDto,
  updateStockTransferSchema,
  type CreateStockTransferDto,
  type InTransitValueDto,
  type ReceiveStockTransferDto,
  type StockTransferDto,
  type StockTransferWithLinesDto,
  type TransfersAwaitingReceiptDto,
  type UpdateStockTransferDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { INVENTORY_PERMISSIONS as P, canViewCosts } from '../../../shared/auth/inventory-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { StockTransfersService } from '../application/services/stock-transfers.service';
import { InventorySettingsService } from '../application/services/inventory-settings.service';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import type { StockTransferWithLines } from '../domain/stock-transfer.entity';
import { InventoryEventPublisher } from '../infrastructure/events/inventory-event-publisher';
import { moneyToDto } from './money.mapper';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

export function withLinesToDto(transfer: StockTransferWithLines, showCost: boolean): StockTransferWithLinesDto {
  return stockTransferWithLinesSchema.parse({
    ...transfer,
    lines: transfer.lines.map((line) => ({
      id: line.id,
      lineNumber: line.lineNumber,
      productVariantId: line.productVariantId,
      quantity: line.quantity,
      unitOfMeasureId: line.unitOfMeasureId,
      unitFactor: line.unitFactor,
      lots: line.lots,
      dispatchedQuantity: line.dispatched.reduce((sum, piece) => sum + piece.quantity, 0),
      dispatchedValue: showCost && line.dispatchedValue ? moneyToDto(line.dispatchedValue) : null,
      receivedQuantity: line.receivedQuantity,
      notes: line.notes,
    })),
  });
}

const VIEW = [P.transfersManage, P.transfersApprove] as const;

/** Warehouse transfer documents (migration 0083). Drafts need transfers.manage; moving goods needs transfers.approve. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(P.transfersManage)
@AuditedByEvents('create / dispatch / receive / post / cancel publish inventory.stock_transfer events; edits have @AuditAction')
@Controller('stock-transfers')
export class StockTransfersController {
  constructor(
    private readonly service: StockTransfersService,
    private readonly connections: TenantConnectionManager,
    private readonly events: InventoryEventPublisher,
    private readonly settings: InventorySettingsService,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...VIEW)
  /**
   * With `limit`: one page of the filtered list (gap #59) — status tab, from / to / either warehouse, date, branch
   * (either side, the user's branches in SQL), search. Without: the plain list.
   */
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(stockTransferQuerySchema)) query: StockTransferQueryDto,
  ): Promise<StockTransferDto[] | DocumentPageDto<StockTransferDto>> {
    const db = this.connections.getClient(schema);
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const { transferLateAfterDays } = await this.settings.get(db);
      const page = await this.service.page(
        db,
        documentFiltersOf(query),
        {
          warehouseId: query.warehouseId,
          fromWarehouseId: query.fromWarehouseId,
          toWarehouseId: query.toWarehouseId,
          lateAfterDays: query.late === 'true' ? transferLateAfterDays : undefined,
        },
        await listScopeOf(db, user),
        paging,
      );
      const lateBefore = Date.now() - transferLateAfterDays * 86_400_000;
      return toDocumentPageDto(
        page,
        page.rows.map((row) =>
          stockTransferSchema.parse({
            ...row,
            late: row.status === 'in_transit' && row.dispatchedAt !== null && row.dispatchedAt.getTime() < lateBefore,
          }),
        ),
        paging,
      );
    }
    const rows = await this.service.list(db, { status: query.status, warehouseId: query.warehouseId, toWarehouseId: query.toWarehouseId });
    return rows.map((row) => stockTransferSchema.parse(row));
  }

  /**
   * W7: transfers dispatched into the user's warehouses (his branches; vans aside — the rep receives his own loads) that
   * nobody received yet, and how many are late per the inventory setting. Feeds the home page's «needs attention».
   */
  @Get('awaiting-receipt')
  @RequirePermissions(P.transfersApprove)
  async awaitingReceipt(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
  ): Promise<TransfersAwaitingReceiptDto> {
    const db = this.connections.getClient(schema);
    const { transferLateAfterDays } = await this.settings.get(db);
    const counts = await this.service.awaitingReceipt(db, await listScopeOf(db, user), transferLateAfterDays);
    return transfersAwaitingReceiptSchema.parse({ ...counts, lateAfterDays: transferLateAfterDays });
  }

  /** Goods on the road, per destination warehouse (valuation report). */
  @Get('in-transit-value')
  @RequirePermissions(P.costsView)
  async inTransitValue(@CurrentTenantSchema() schema: string): Promise<InTransitValueDto[]> {
    const rows = await this.service.inTransitValue(this.connections.getClient(schema));
    return rows.map((row) =>
      inTransitValueSchema.parse({
        toWarehouseId: row.toWarehouseId,
        transfers: row.transfers,
        value: { amountMinorUnits: row.valueMinorUnits, currency: row.currency },
      }),
    );
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...VIEW)
  async get(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<StockTransferWithLinesDto> {
    const transfer = await this.service.getById(this.connections.getClient(schema), id);
    return withLinesToDto(transfer, canViewCosts(user.permissions));
  }

  @Post()
  @CheckDocumentDates('transferDate')
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createStockTransferSchema)) body: CreateStockTransferDto,
  ): Promise<StockTransferWithLinesDto> {
    const transfer = await this.service.create(this.connections.getClient(schema), body, user.sub);
    this.events.publish('stock_transfer', 'created', { schema, entityId: transfer.id, actorUserId: user.sub });
    return withLinesToDto(transfer, canViewCosts(user.permissions));
  }

  @AuditAction('inventory', 'stock_transfer', { table: 'stock_transfers' })
  @Patch(':id')
  @CheckDocumentDates('transferDate')
  async update(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateStockTransferSchema)) body: UpdateStockTransferDto,
  ): Promise<StockTransferWithLinesDto> {
    const transfer = await this.service.update(this.connections.getClient(schema), id, body);
    return withLinesToDto(transfer, canViewCosts(user.permissions));
  }

  @AuditAction('inventory', 'stock_transfer', { table: 'stock_transfers' })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    await this.service.delete(this.connections.getClient(schema), id);
  }

  @Post(':id/dispatch')
  @RequirePermissions(P.transfersApprove)
  async dispatch(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<StockTransferWithLinesDto> {
    const transfer = await this.service.dispatch(this.connections.getClient(schema), id, { schema, userId: user.sub });
    this.events.publish('stock_transfer', 'dispatched', { schema, entityId: id, actorUserId: user.sub });
    return withLinesToDto(transfer, canViewCosts(user.permissions));
  }

  @Post(':id/receive')
  @RequirePermissions(P.transfersApprove)
  async receive(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(receiveStockTransferSchema)) body: ReceiveStockTransferDto,
  ): Promise<StockTransferWithLinesDto> {
    const transfer = await this.service.receive(this.connections.getClient(schema), id, body, {
      schema,
      userId: user.sub,
    });
    this.events.publish('stock_transfer', 'received', { schema, entityId: id, actorUserId: user.sub });
    return withLinesToDto(transfer, canViewCosts(user.permissions));
  }

  /** Dispatch + receive in one step. */
  @Post(':id/post')
  @RequirePermissions(P.transfersApprove)
  async post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<StockTransferWithLinesDto> {
    const transfer = await this.service.post(this.connections.getClient(schema), id, { schema, userId: user.sub });
    this.events.publish('stock_transfer', 'received', { schema, entityId: id, actorUserId: user.sub });
    return withLinesToDto(transfer, canViewCosts(user.permissions));
  }

  /** A draft needs transfers.manage; cancelling one in transit moves goods back, so it needs transfers.approve. */
  @Post(':id/cancel')
  @RequirePermissions()
  @RequireAnyPermission(...VIEW)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<StockTransferWithLinesDto> {
    const db = this.connections.getClient(schema);
    const current = await this.service.getById(db, id);
    const needed = current.status === 'in_transit' ? P.transfersApprove : P.transfersManage;
    if (!user.permissions.includes(needed)) {
      throw new ForbiddenException(`Missing required permission(s): ${needed}.`);
    }
    const transfer = await this.service.cancel(db, id, { schema, userId: user.sub });
    this.events.publish('stock_transfer', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return withLinesToDto(transfer, canViewCosts(user.permissions));
  }
}
