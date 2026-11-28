import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  salesReturnSchema,
  salesReturnWithLinesSchema,
  salesReturnConfirmationSchema,
  createSalesReturnSchema,
  type SalesReturnDto,
  type SalesReturnWithLinesDto,
  type SalesReturnConfirmationDto,
  type CreateSalesReturnDto,
} from '@erp-platform/contracts';
import type { SalesReturn, SalesReturnWithLines, SalesReturnConfirmation } from '../domain/sales-return.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { OVERRIDE_LIMITS_PERMISSION } from '../application/services/sales-limits.service';
import { SalesReturnsService } from '../application/services/sales-returns.service';
import { SalesEventPublisher } from '../infrastructure/events/sales-event-publisher';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';

function returnToDto(salesReturn: SalesReturn): SalesReturnDto {
  return salesReturnSchema.parse(salesReturn);
}

function returnWithLinesToDto(salesReturn: SalesReturnWithLines): SalesReturnWithLinesDto {
  return salesReturnWithLinesSchema.parse(salesReturn);
}

function confirmationToDto(confirmation: SalesReturnConfirmation): SalesReturnConfirmationDto {
  return salesReturnConfirmationSchema.parse(confirmation);
}

/**
 * No PlanFeatureGuard: intentionally excluded — a return is a post-invoice
 * adjustment, not one of the 3 optional pre-invoice document-chain steps
 * PlanFeatureGuard gates (see feature-catalog.ts).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditedByEvents('every write publishes a sales.sales_return event (confirm through the Outbox)')
@Controller('sales-returns')
export class SalesReturnsController {
  constructor(
    private readonly service: SalesReturnsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: SalesEventPublisher,
  ) {}

  @Get()
  @RequirePermissions(S.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) query: DocumentPageQueryDto,
    @Query('deliveryId') deliveryId?: string,
  ): Promise<SalesReturnDto[] | DocumentPageDto<SalesReturnDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page of the filtered list (gap #59), scoped in SQL. Without: the plain list.
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, documentFiltersOf(query), await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows.map(returnToDto), paging);
    }
    const returns = deliveryId
      ? await this.service.listByDeliveryId(db, deliveryId)
      : await this.service.list(db);
    return returns.map(returnToDto);
  }

  @Get(':id')
  @RequirePermissions(S.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<SalesReturnWithLinesDto> {
    const db = this.connections.getClient(schema);
    const salesReturn = await this.service.getById(db, id);
    return returnWithLinesToDto(salesReturn);
  }

  @Post()
  @CheckDocumentDates('returnDate')
  @RequirePermissions(S.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createSalesReturnSchema)) body: CreateSalesReturnDto,
  ): Promise<SalesReturnWithLinesDto> {
    const db = this.connections.getClient(schema);
    const salesReturn = await this.service.create(db, body, {
      canOverride: user.permissions.includes(OVERRIDE_LIMITS_PERMISSION),
    });
    this.events.publish('sales_return', 'created', { schema, entityId: salesReturn.id, actorUserId: user.sub });
    return returnWithLinesToDto(salesReturn);
  }

  /**
   * The one-way door — and, like PurchaseInvoicesController.post(), the
   * one action in this controller that does NOT call
   * this.events.publish(). Confirming now writes BOTH its integration
   * events to the Outbox inside SalesReturnsService.confirm() itself
   * (the stock fact AND the sales-credit-note financial fact),
   * atomically with the status flip and the credit note's own creation
   * (CLAUDE.md §2.7) — see that service's own comment. The response
   * includes the auto-generated credit note's id.
   */
  @Post(':id/confirm')
  @RequirePermissions(S.invoicesPost)
  async confirm(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<SalesReturnConfirmationDto> {
    const db = this.connections.getClient(schema);
    const confirmation = await this.service.confirm(db, id, schema, user.sub);
    return confirmationToDto(confirmation);
  }

  @Post(':id/cancel')
  @RequirePermissions(S.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<SalesReturnDto> {
    const db = this.connections.getClient(schema);
    const salesReturn = await this.service.cancel(db, id);
    this.events.publish('sales_return', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return returnToDto(salesReturn);
  }

  @Delete(':id')
  @RequirePermissions(S.cancel)
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<void> {
    const db = this.connections.getClient(schema);
    await this.service.delete(db, id);
    this.events.publish('sales_return', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
