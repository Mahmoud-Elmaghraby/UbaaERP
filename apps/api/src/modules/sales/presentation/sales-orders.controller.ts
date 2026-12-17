import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  salesOrderSchema,
  salesOrderListItemSchema,
  type SalesOrderListItemDto,
  salesOrderWithLinesSchema,
  createSalesOrderSchema,
  updateSalesOrderSchema,
  closeSalesOrderSchema,
  type CloseSalesOrderDto,
  type SalesOrderDto,
  type SalesOrderWithLinesDto,
  type CreateSalesOrderDto,
  type UpdateSalesOrderDto,
} from '@erp-platform/contracts';
import { creditOverrideSchema, type CreditOverrideDto, type SalesLimitsCheckDto } from '@erp-platform/contracts';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto } from '@erp-platform/contracts';
import type { Money } from '@erp-platform/shared-kernel';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import type { SalesOrder, SalesOrderWithLines } from '../domain/sales-order.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { SalesOrdersService } from '../application/services/sales-orders.service';
import { SalesEventPublisher } from '../infrastructure/events/sales-event-publisher';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

function orderToDto(order: SalesOrder): SalesOrderDto {
  return salesOrderSchema.parse({
    ...order,
    discountFixedAmount: order.discountFixedAmount ? moneyToDto(order.discountFixedAmount) : null,
  });
}

export function orderWithLinesToDto(order: SalesOrderWithLines): SalesOrderWithLinesDto {
  return salesOrderWithLinesSchema.parse({
    ...order,
    discountFixedAmount: order.discountFixedAmount ? moneyToDto(order.discountFixedAmount) : null,
    lines: order.lines.map((line) => ({
      ...line,
      unitPrice: moneyToDto(line.unitPrice),
      discountFixedAmount: line.discountFixedAmount ? moneyToDto(line.discountFixedAmount) : null,
    })),
    subtotalAmount: moneyToDto(order.subtotalAmount),
    totalAmount: moneyToDto(order.totalAmount),
  });
}

/** Optional document-chain module — gated by PlanFeatureGuard (SALES_SALES_ORDERS). */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.SALES_SALES_ORDERS)
@AuditedByEvents('every write publishes a sales.sales_order event')
@Controller('sales-orders')
export class SalesOrdersController {
  constructor(
    private readonly service: SalesOrdersService,
    private readonly connections: TenantConnectionManager,
    private readonly events: SalesEventPublisher,
  ) {}

  /**
   * With `limit`: one page of the filtered list (gap #59), each row with its customer and invoiced amount; branch
   * and reps' own-records limits applied in SQL. Without: the plain list (pickers).
   */
  @Get()
  @RequirePermissions(S.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) query: DocumentPageQueryDto,
  ): Promise<SalesOrderListItemDto[] | DocumentPageDto<SalesOrderListItemDto>> {
    const db = this.connections.getClient(schema);
    const toItem = (order: SalesOrder & { totalAmount: Money | null; customerName?: string; invoicedMinorUnits?: string }) =>
      salesOrderListItemSchema.parse({
        ...orderToDto(order),
        totalAmount: order.totalAmount ? moneyToDto(order.totalAmount) : null,
        customerName: order.customerName,
        invoicedMinorUnits: order.invoicedMinorUnits,
      });
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (!paging) {
      // The plain list (order pickers) carries each order's customer, so a form needn't load every customer (gap #59).
      const orders = await this.service.listWithTotals(db);
      const ids = [...new Set(orders.map((order) => order.customerId))];
      const names = ids.length
        ? new Map((await db.selectFrom('customers').select(['id', 'name']).where('id', 'in', ids).execute()).map((c) => [c.id, c.name]))
        : new Map<string, string>();
      return orders.map((order) => toItem({ ...order, customerName: names.get(order.customerId) }));
    }
    const page = await this.service.page(db, documentFiltersOf(query), await listScopeOf(db, user), paging);
    return toDocumentPageDto(page, page.rows.map(toItem), paging);
  }

  @Get(':id/limits-check')
  @RequirePermissions(S.view)
  limitsCheck(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<SalesLimitsCheckDto> {
    return this.service.limitsCheck(this.connections.getClient(schema), id, schema, user.permissions);
  }

  @Get(':id')
  @RequirePermissions(S.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<SalesOrderWithLinesDto> {
    const db = this.connections.getClient(schema);
    const order = await this.service.getById(db, id);
    return orderWithLinesToDto(order);
  }

  @Post()
  @RequirePermissions(S.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createSalesOrderSchema)) body: CreateSalesOrderDto,
  ): Promise<SalesOrderWithLinesDto> {
    const db = this.connections.getClient(schema);
    const order = await this.service.create(
      db,
      {
        ...body,
        discountFixedAmount: body.discountFixedAmount ? moneyFromDto(body.discountFixedAmount) : body.discountFixedAmount,
        lines: body.lines?.map((line) => ({
          ...line,
          unitPrice: moneyFromDto(line.unitPrice),
          discountFixedAmount: line.discountFixedAmount ? moneyFromDto(line.discountFixedAmount) : line.discountFixedAmount,
        })),
      },
      schema,
    );
    this.events.publish('sales_order', 'created', { schema, entityId: order.id, actorUserId: user.sub });
    return orderWithLinesToDto(order);
  }

  @Patch(':id')
  @RequirePermissions(S.create)
  async update(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateSalesOrderSchema)) body: UpdateSalesOrderDto,
  ): Promise<SalesOrderWithLinesDto> {
    const db = this.connections.getClient(schema);
    const order = await this.service.update(
      db,
      id,
      {
        ...body,
        discountFixedAmount: body.discountFixedAmount ? moneyFromDto(body.discountFixedAmount) : body.discountFixedAmount,
        lines: body.lines?.map((line) => ({
          ...line,
          unitPrice: moneyFromDto(line.unitPrice),
          discountFixedAmount: line.discountFixedAmount ? moneyFromDto(line.discountFixedAmount) : line.discountFixedAmount,
        })),
      },
      schema,
    );
    this.events.publish('sales_order', 'updated', { schema, entityId: id, actorUserId: user.sub });
    return orderWithLinesToDto(order);
  }

  @Post(':id/confirm')
  @RequirePermissions(S.ordersConfirm)
  async confirm(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(creditOverrideSchema)) body: CreditOverrideDto,
  ): Promise<SalesOrderDto> {
    const db = this.connections.getClient(schema);
    const order = await this.service.confirm(
      db,
      id,
      { canOverride: user.permissions.includes('sales.override_credit_limit'), overrideReason: body?.creditOverrideReason, actorUserId: user.sub },
      { schema, permissions: user.permissions },
    );
    this.events.publish('sales_order', 'confirmed', { schema, entityId: id, actorUserId: user.sub });
    return orderToDto(order);
  }

  @Post(':id/cancel')
  @RequirePermissions(S.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<SalesOrderDto> {
    const db = this.connections.getClient(schema);
    const order = await this.service.cancel(db, id);
    this.events.publish('sales_order', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return orderToDto(order);
  }

  /** Gap #90: close what is left undelivered of the order (reason required, kept in the audit log). */
  @Post(':id/close')
  @RequirePermissions(S.cancel)
  async close(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(closeSalesOrderSchema)) body: CloseSalesOrderDto,
  ): Promise<SalesOrderDto> {
    const db = this.connections.getClient(schema);
    const order = await this.service.close(db, id, { userId: user.sub, reason: body.reason });
    this.events.publish('sales_order', 'closed', { schema, entityId: id, actorUserId: user.sub, metadata: { reason: body.reason } });
    return orderToDto(order);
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
    this.events.publish('sales_order', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
