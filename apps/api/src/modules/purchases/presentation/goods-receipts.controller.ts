import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  goodsReceiptSchema,
  goodsReceiptWithLinesSchema,
  createGoodsReceiptSchema,
  type GoodsReceiptDto,
  type GoodsReceiptWithLinesDto,
  type CreateGoodsReceiptDto,
} from '@erp-platform/contracts';
import type { GoodsReceipt, GoodsReceiptWithLines } from '../domain/goods-receipt.entity';
import type { StockBackdateCheckDto } from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PURCHASES_PERMISSIONS as PU } from '../../../shared/auth/trade-permissions';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { GoodsReceiptsService } from '../application/services/goods-receipts.service';
import { PurchasesEventPublisher } from '../infrastructure/events/purchases-event-publisher';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

function receiptToDto(receipt: GoodsReceipt): GoodsReceiptDto {
  return goodsReceiptSchema.parse(receipt);
}

function receiptWithLinesToDto(receipt: GoodsReceiptWithLines): GoodsReceiptWithLinesDto {
  return goodsReceiptWithLinesSchema.parse({
    ...receipt,
    lines: receipt.lines.map((line) => ({ ...line, unitCost: moneyToDto(line.unitCost) })),
  });
}

/** Optional document-chain module — gated by PlanFeatureGuard (PURCHASES_GOODS_RECEIPTS). */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.PURCHASES_GOODS_RECEIPTS)
@AuditedByEvents('every write publishes a purchases.goods_receipt event (confirm through the Outbox)')
@Controller('goods-receipts')
export class GoodsReceiptsController {
  constructor(
    private readonly service: GoodsReceiptsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: PurchasesEventPublisher,
  ) {}

  @Get()
  @RequirePermissions(PU.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) pageQuery: DocumentPageQueryDto,
    @Query('purchaseOrderId') purchaseOrderId?: string,
  ): Promise<GoodsReceiptDto[] | DocumentPageDto<GoodsReceiptDto>> {
    // With `limit`: one page of the filtered list (gap #59), branch limits applied in SQL. Without: the plain list.
    const paging = requestedPage(pageQuery, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const pageDb = this.connections.getClient(schema);
      const page = await this.service.page(pageDb, documentFiltersOf(pageQuery), await listScopeOf(pageDb, user), paging);
      return toDocumentPageDto(page, page.rows.map(receiptToDto), paging);
    }
    const db = this.connections.getClient(schema);
    const receipts = purchaseOrderId
      ? await this.service.listByPurchaseOrderId(db, purchaseOrderId)
      : await this.service.list(db);
    return receipts.map(receiptToDto);
  }

  @Get(':id/backdate-check')
  @RequirePermissions(PU.view)
  backdateCheck(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<StockBackdateCheckDto> {
    return this.service.backdateCheck(this.connections.getClient(schema), id);
  }

  @Get(':id')
  @RequirePermissions(PU.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<GoodsReceiptWithLinesDto> {
    const db = this.connections.getClient(schema);
    const receipt = await this.service.getById(db, id);
    return receiptWithLinesToDto(receipt);
  }

  @Post()
  @CheckDocumentDates('receivedDate')
  @RequirePermissions(PU.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createGoodsReceiptSchema)) body: CreateGoodsReceiptDto,
  ): Promise<GoodsReceiptWithLinesDto> {
    const db = this.connections.getClient(schema);
    const receipt = await this.service.create(db, {
      ...body,
      lines: body.lines.map((line) => ({
        ...line,
        unitCost: line.unitCost ? moneyFromDto(line.unitCost) : undefined,
      })),
    });
    this.events.publish('goods_receipt', 'created', { schema, entityId: receipt.id, actorUserId: user.sub });
    return receiptWithLinesToDto(receipt);
  }

  /**
   * The one-way door — and, like DeliveriesController.confirm(), the one
   * action in this controller that does NOT call this.events.publish().
   * Confirming writes the 'purchases.goods_receipt.confirmed' integration
   * event to the Outbox inside GoodsReceiptsService.confirm() itself,
   * atomically with the status flip and the parent PO's status recompute
   * (CLAUDE.md §2.7). OutboxDispatcherService is what actually puts the
   * event on the Event Bus, on its own schedule, for
   * Inventory's GoodsReceiptStockListener to consume (CLAUDE.md §2.6 —
   * never a direct call from Purchases into Inventory).
   */
  @Post(':id/confirm')
  @RequirePermissions(PU.post)
  async confirm(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<GoodsReceiptWithLinesDto> {
    const db = this.connections.getClient(schema);
    const receipt = await this.service.confirm(db, id, schema, user.sub);
    return receiptWithLinesToDto(receipt);
  }

  @Post(':id/cancel')
  @RequirePermissions(PU.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<GoodsReceiptDto> {
    const db = this.connections.getClient(schema);
    const receipt = await this.service.cancel(db, id);
    this.events.publish('goods_receipt', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return receiptToDto(receipt);
  }

  @Delete(':id')
  @RequirePermissions(PU.cancel)
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<void> {
    const db = this.connections.getClient(schema);
    await this.service.delete(db, id);
    this.events.publish('goods_receipt', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
