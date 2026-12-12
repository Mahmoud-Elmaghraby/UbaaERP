import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { sfIdempotencyKeySchema, sfOrdersPageQuerySchema, sfPlaceOrderSchema, sfPushStateSchema, type SfOrdersPageQuery, type SfPlaceOrderInput } from '@erp-platform/contracts';
import { CustomerAuthGuard, StaffAuthGuard } from '../../../shared/auth/auth.guards';
import { AppError } from '../../../shared/errors/app-error';
import { CurrentCustomer, CurrentTenant, type AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { OrderPushService } from '../application/order-push.service';
import { OrdersService } from '../application/orders.service';

/** `/app/v1/orders`: the customer's own orders (plan §5). */
@Controller('app/v1/orders')
@UseGuards(CustomerAuthGuard)
export class AppOrdersController {
  constructor(private readonly orders: OrdersService) {}

  /** 201 for a new order, 200 when the Idempotency-Key was already used (the first order is returned). */
  @Post()
  async place(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body(new ZodValidationPipe(sfPlaceOrderSchema)) body: SfPlaceOrderInput,
    @Res({ passthrough: true }) res: Response,
  ) {
    const key = sfIdempotencyKeySchema.safeParse(rawKey);
    if (!key.success) throw new AppError(400, 'idempotency_key_required');
    const { order, replayed } = await this.orders.place(tenant, customer, key.data, body);
    res.status(replayed ? 200 : 201);
    return order;
  }

  /** `?cursor=&limit=`: newest first, a page at a time. */
  @Get()
  list(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Query(new ZodValidationPipe(sfOrdersPageQuerySchema)) query: SfOrdersPageQuery) {
    return this.orders.list(tenant, customer, query);
  }

  /** Declared before `:id` so the path is not read as an order id. */
  @Get('suggested')
  suggested(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.orders.suggested(tenant, customer);
  }

  @Get(':id')
  get(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.orders.get(tenant, customer, id);
  }

  @Get(':id/invoices')
  invoices(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.orders.invoices(tenant, customer, id);
  }

  @Post(':id/reorder')
  @HttpCode(200)
  reorder(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.orders.reorder(tenant, customer, id);
  }
}

/** `/panel/v1/orders`: the orders list with push state; retry a failed push (plan §6). Review happens in Ubaa. */
@Controller('panel/v1/orders')
@UseGuards(StaffAuthGuard)
export class PanelOrdersController {
  constructor(private readonly push: OrderPushService) {}

  @Get()
  list(@CurrentTenant() tenant: ResolvedTenant, @Query('pushState', new ZodValidationPipe(sfPushStateSchema.optional())) pushState?: 'pending' | 'sent' | 'failed') {
    return this.push.list(tenant, pushState);
  }

  @Post(':id/retry-push')
  @HttpCode(204)
  async retry(@CurrentTenant() tenant: ResolvedTenant, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.push.retry(tenant, id);
  }
}
