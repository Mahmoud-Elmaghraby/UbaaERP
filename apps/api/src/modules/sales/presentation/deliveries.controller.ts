import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  deliverySchema,
  deliveryWithLinesSchema,
  createDeliverySchema,
  type DeliveryDto,
  type DeliveryWithLinesDto,
  type CreateDeliveryDto,
} from '@erp-platform/contracts';
import type { Delivery, DeliveryWithLines } from '../domain/delivery.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { DeliveriesService } from '../application/services/deliveries.service';
import { SalesEventPublisher } from '../infrastructure/events/sales-event-publisher';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';

function deliveryToDto(delivery: Delivery & { salesOrderNumber?: string; customerName?: string; warehouseName?: string }): DeliveryDto {
  return deliverySchema.parse(delivery);
}

export function deliveryWithLinesToDto(delivery: DeliveryWithLines & { salesOrderNumber?: string; customerName?: string }): DeliveryWithLinesDto {
  return deliveryWithLinesSchema.parse(delivery);
}

/** Optional document-chain module — gated by PlanFeatureGuard (SALES_DELIVERIES). */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.SALES_DELIVERIES)
@AuditedByEvents('every write publishes a sales.delivery event (confirm through the Outbox)')
@Controller('deliveries')
export class DeliveriesController {
  constructor(
    private readonly service: DeliveriesService,
    private readonly connections: TenantConnectionManager,
    private readonly events: SalesEventPublisher,
  ) {}

  /**
   * With `limit`: one page of the filtered list (gap #59), branch (by warehouse) and reps' own-records limits applied
   * in SQL. Without: the plain list (an order's deliveries, pickers).
   */
  @Get()
  @RequireAnyPermission(S.view, S.deliveriesView)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) query: DocumentPageQueryDto,
    @Query('salesOrderId') salesOrderId?: string,
  ): Promise<DeliveryDto[] | DocumentPageDto<DeliveryDto>> {
    const db = this.connections.getClient(schema);
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, documentFiltersOf(query), await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows.map(deliveryToDto), paging);
    }
    const deliveries = salesOrderId
      ? await this.service.listBySalesOrderId(db, salesOrderId)
      : await this.service.list(db);
    const heads = await this.service.orderHeads(db, deliveries.map((delivery) => delivery.salesOrderId));
    return deliveries.map((delivery) => deliveryToDto({ ...delivery, ...heads.get(delivery.salesOrderId) }));
  }

  @Get(':id')
  @RequireAnyPermission(S.view, S.deliveriesView)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<DeliveryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const delivery = await this.service.getById(db, id);
    const heads = await this.service.orderHeads(db, [delivery.salesOrderId]);
    return deliveryWithLinesToDto({ ...delivery, ...heads.get(delivery.salesOrderId) });
  }

  @Post()
  @CheckDocumentDates('deliveryDate')
  @RequirePermissions(S.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createDeliverySchema)) body: CreateDeliveryDto,
  ): Promise<DeliveryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const delivery = await this.service.create(db, body);
    this.events.publish('delivery', 'created', { schema, entityId: delivery.id, actorUserId: user.sub });
    return deliveryWithLinesToDto(delivery);
  }

  /**
   * The one-way door — and, like PurchaseInvoicesController.post(), the
   * one action in this controller that does NOT call
   * this.events.publish(). Confirming writes its integration event to
   * the Outbox inside DeliveriesService.confirm() itself, atomically
   * with the status flip (CLAUDE.md §2.7) — this now feeds both
   * Inventory's stock decrease and, transitively, Accounting's COGS
   * auto-posting (Stage 6), so it needs Outbox's never-silently-lost
   * guarantee. OutboxDispatcherService is what actually puts
   * 'sales.delivery.confirmed' on the Event Bus, on its own schedule.
   */
  @Post(':id/confirm')
  @RequirePermissions(S.deliveriesConfirm)
  async confirm(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<DeliveryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const delivery = await this.service.confirm(db, id, schema, user.sub);
    return deliveryWithLinesToDto(delivery);
  }

  @Post(':id/cancel')
  @RequirePermissions(S.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<DeliveryDto> {
    const db = this.connections.getClient(schema);
    const delivery = await this.service.cancel(db, id);
    this.events.publish('delivery', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return deliveryToDto(delivery);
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
    this.events.publish('delivery', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
