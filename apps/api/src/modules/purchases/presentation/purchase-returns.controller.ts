import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  purchaseReturnSchema,
  purchaseReturnWithLinesSchema,
  createPurchaseReturnSchema,
  updatePurchaseReturnSchema,
  purchaseReturnableQuerySchema,
  type PurchaseReturnDto,
  type PurchaseReturnWithLinesDto,
  type CreatePurchaseReturnDto,
  type UpdatePurchaseReturnDto,
  type PurchaseReturnableQueryDto,
  type PurchaseReturnableItemDto,
} from '@erp-platform/contracts';
import type { PurchaseReturn, PurchaseReturnWithLines } from '../domain/purchase-return.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PURCHASES_PERMISSIONS as PU } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { PurchaseReturnsService } from '../application/services/purchase-returns.service';
import { PurchasesEventPublisher } from '../infrastructure/events/purchases-event-publisher';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

function returnToDto(purchaseReturn: PurchaseReturn): PurchaseReturnDto {
  return purchaseReturnSchema.parse(purchaseReturn);
}

function returnWithLinesToDto(purchaseReturn: PurchaseReturnWithLines): PurchaseReturnWithLinesDto {
  return purchaseReturnWithLinesSchema.parse(purchaseReturn);
}

/**
 * No PlanFeatureGuard: intentionally excluded — a return is a post-invoice
 * adjustment, not one of the 4 optional pre-invoice document-chain steps
 * PlanFeatureGuard gates (see feature-catalog.ts).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditedByEvents('every write publishes a purchases.purchase_return event (confirm through the Outbox)')
@Controller('purchase-returns')
export class PurchaseReturnsController {
  constructor(
    private readonly service: PurchaseReturnsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: PurchasesEventPublisher,
  ) {}

  @Get()
  @RequirePermissions(PU.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) pageQuery: DocumentPageQueryDto,
    @Query('goodsReceiptId') goodsReceiptId?: string,
  ): Promise<PurchaseReturnDto[] | DocumentPageDto<PurchaseReturnDto>> {
    // With `limit`: one page of the filtered list (gap #59), branch limits applied in SQL. Without: the plain list.
    const paging = requestedPage(pageQuery, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const pageDb = this.connections.getClient(schema);
      const page = await this.service.page(pageDb, documentFiltersOf(pageQuery), await listScopeOf(pageDb, user), paging);
      return toDocumentPageDto(page, page.rows.map(returnToDto), paging);
    }
    const db = this.connections.getClient(schema);
    const returns = goodsReceiptId
      ? await this.service.listByGoodsReceiptId(db, goodsReceiptId)
      : await this.service.list(db);
    return returns.map(returnToDto);
  }

  /** What can still go back to a supplier (or from an invoice / a receipt), per item — the return page's hints (gap #72). */
  @Get('returnable')
  @RequirePermissions(PU.view)
  returnable(
    @CurrentTenantSchema() schema: string,
    @Query(new ZodValidationPipe(purchaseReturnableQuerySchema)) query: PurchaseReturnableQueryDto,
  ): Promise<PurchaseReturnableItemDto[]> {
    return this.service.returnable(this.connections.getClient(schema), query);
  }

  @Get(':id')
  @RequirePermissions(PU.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<PurchaseReturnWithLinesDto> {
    const db = this.connections.getClient(schema);
    const purchaseReturn = await this.service.getById(db, id);
    return returnWithLinesToDto(purchaseReturn);
  }

  @Post()
  @CheckDocumentDates('returnDate')
  @RequirePermissions(PU.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createPurchaseReturnSchema)) body: CreatePurchaseReturnDto,
  ): Promise<PurchaseReturnWithLinesDto> {
    const db = this.connections.getClient(schema);
    const purchaseReturn = await this.service.create(db, body);
    this.events.publish('purchase_return', 'created', {
      schema,
      entityId: purchaseReturn.id,
      actorUserId: user.sub,
    });
    return returnWithLinesToDto(purchaseReturn);
  }

  /** Edits a draft, sent whole as on create (gap #72); audited field by field (no lifecycle event carries it). */
  @Patch(':id')
  @CheckDocumentDates('returnDate')
  @RequirePermissions(PU.create)
  @AuditAction('purchases', 'purchase_return', {
    table: 'purchase_returns',
    action: 'updated',
    children: [{ table: 'purchase_return_lines', parentKey: 'purchase_return_id', key: ['goods_receipt_line_id', 'unit_of_measure_id'], name: 'line' }],
  })
  async update(
    @CurrentTenantSchema() schema: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updatePurchaseReturnSchema)) body: UpdatePurchaseReturnDto,
  ): Promise<PurchaseReturnWithLinesDto> {
    return returnWithLinesToDto(await this.service.update(this.connections.getClient(schema), id, body));
  }

  /**
   * The one-way door — like GoodsReceiptsController.confirm(), this does
   * NOT call this.events.publish(): PurchaseReturnsService.confirm()
   * writes 'purchases.purchase_return.confirmed' to the Outbox atomically
   * with the status flip, and OutboxDispatcherService puts it on the
   * Event Bus (where Inventory's PurchaseReturnStockListener picks it up).
   */
  @Post(':id/confirm')
  @RequirePermissions(PU.post)
  async confirm(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<PurchaseReturnWithLinesDto> {
    const db = this.connections.getClient(schema);
    const confirmation = await this.service.confirm(db, id, schema, user.sub);
    return returnWithLinesToDto(confirmation);
  }

  @Post(':id/cancel')
  @RequirePermissions(PU.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<PurchaseReturnDto> {
    const db = this.connections.getClient(schema);
    const purchaseReturn = await this.service.cancel(db, id);
    this.events.publish('purchase_return', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return returnToDto(purchaseReturn);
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
    this.events.publish('purchase_return', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
