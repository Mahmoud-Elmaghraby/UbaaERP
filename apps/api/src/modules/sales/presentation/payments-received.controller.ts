import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  paymentReceivedSchema,
  paymentReceivedWithAllocationsSchema,
  createPaymentReceivedSchema,
  allocatePaymentReceivedSchema,
  voidPaymentSchema,
  setPaymentCollectorSchema,
  type SetPaymentCollectorDto,
  type VoidPaymentDto,
  type PaymentReceivedDto,
  type PaymentReceivedWithAllocationsDto,
  type CreatePaymentReceivedDto,
  type AllocatePaymentReceivedDto,
  type PaymentReceivedRegisterRowDto,
} from '@erp-platform/contracts';
import type { PaymentReceived, PaymentReceivedWithAllocations } from '../domain/payment-received.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { PaymentsReceivedService } from '../application/services/payments-received.service';
import { SalesRegisterService } from '../application/services/sales-register.service';
import { SalesEventPublisher } from '../infrastructure/events/sales-event-publisher';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { assertFeatureOn } from '../../../shared/auth/assert-feature-on';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage } from '../../../shared/list-scope/paged-documents';
import { salesScopeOf } from '../../../shared/sales-scope/sales-scope';
import { formatArMessage } from '../../../shared/errors/error-messages.ar';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The collector's name, for a single receipt (gap #95). */
async function withCollectorName<T extends { collectedByRepId: string | null }>(db: Kysely<TenantDatabase>, dto: T): Promise<T> {
  if (!dto.collectedByRepId) return { ...dto, collectedByRepName: null };
  const rep = await db.selectFrom('sales_reps').select('name').where('id', '=', dto.collectedByRepId).executeTakeFirst();
  return { ...dto, collectedByRepName: rep?.name ?? null };
}

function paymentToDto(payment: PaymentReceived): PaymentReceivedDto {
  return paymentReceivedSchema.parse({
    ...payment,
    amount: moneyToDto(payment.amount),
    settlementDiscount: moneyToDto(payment.settlementDiscount),
  });
}

export function paymentWithAllocationsToDto(
  payment: PaymentReceivedWithAllocations,
): PaymentReceivedWithAllocationsDto {
  return paymentReceivedWithAllocationsSchema.parse({
    ...payment,
    amount: moneyToDto(payment.amount),
    settlementDiscount: moneyToDto(payment.settlementDiscount),
    allocations: payment.allocations.map((allocation) => ({
      ...allocation,
      allocatedAmount: moneyToDto(allocation.allocatedAmount),
      settlementDiscount: moneyToDto(allocation.settlementDiscount),
    })),
    unallocatedAmount: moneyToDto(payment.unallocatedAmount),
  });
}

/**
 * No PlanFeatureGuard: intentionally excluded — a payment is required to
 * close out any sale regardless of plan, not one of the optional
 * document-chain steps PlanFeatureGuard gates (see feature-catalog.ts).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditedByEvents('every write publishes a sales.payment_received event; post / allocate / void through the Outbox')
@Controller('payments-received')
export class PaymentsReceivedController {
  constructor(
    private readonly service: PaymentsReceivedService,
    private readonly connections: TenantConnectionManager,
    private readonly events: SalesEventPublisher,
    private readonly register: SalesRegisterService,
  ) {}

  /** Payments with customer name and allocated / unallocated amounts, for lists and an invoice's payments. */
  /**
   * With `limit`: one page of the receipts (gap #59) — status tab (or 'unallocated'), customer, dates, branch,
   * search — with totals of the whole result; branch and reps' own-records limits applied in SQL. Without: the plain
   * list (a customer's or an invoice's receipts).
   */
  @Get('register')
  @RequirePermissions(S.view)
  async paymentRegister(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) query: DocumentPageQueryDto,
    @Query('customerId') customerId?: string,
    @Query('salesInvoiceId') salesInvoiceId?: string,
    @Query('status') status?: string,
    /** Gap #95: the collector (a rep id, or 'none' = no collector). */
    @Query('salesRepId') salesRepId?: string,
  ): Promise<PaymentReceivedRegisterRowDto[] | DocumentPageDto<PaymentReceivedRegisterRowDto>> {
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const db = this.connections.getClient(schema);
      const collector = salesRepId === 'none' || (salesRepId && UUID.test(salesRepId)) ? salesRepId : undefined;
      return this.register.paymentPage(db, documentFiltersOf(query), await listScopeOf(db, user), paging, collector);
    }
    return this.register.payments(this.connections.getClient(schema), {
      customerId: customerId || undefined,
      salesInvoiceId: salesInvoiceId || undefined,
      status: status || undefined,
    });
  }

  @Get()
  @RequirePermissions(S.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @Query('customerId') customerId?: string,
  ): Promise<PaymentReceivedDto[]> {
    const db = this.connections.getClient(schema);
    const payments = customerId
      ? await this.service.listByCustomerId(db, customerId)
      : await this.service.list(db);
    return payments.map(paymentToDto);
  }

  @Get(':id')
  @RequirePermissions(S.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<PaymentReceivedWithAllocationsDto> {
    const db = this.connections.getClient(schema);
    const payment = await this.service.getById(db, id);
    return withCollectorName(db, paymentWithAllocationsToDto(payment));
  }

  @Post()
  @CheckDocumentDates('paymentDate')
  @RequirePermissions(S.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createPaymentReceivedSchema)) body: CreatePaymentReceivedDto,
  ): Promise<PaymentReceivedWithAllocationsDto> {
    if (body.paymentMethod === 'check') assertFeatureOn(user, FEATURE_KEYS.CHEQUES);
    const db = this.connections.getClient(schema);
    // Gap #95: a rep limited to their own records is always the collector of what they record.
    const scope = salesScopeOf(user);
    const payment = await this.service.create(
      db,
      {
        ...body,
        collectedByRepId: scope ? scope.repId : body.collectedByRepId,
        amount: moneyFromDto(body.amount),
        allocations: body.allocations?.map((allocation) => ({
          salesInvoiceId: allocation.salesInvoiceId,
          allocatedAmount: moneyFromDto(allocation.allocatedAmount),
          settlementDiscount: allocation.settlementDiscount ? moneyFromDto(allocation.settlementDiscount) : undefined,
        })),
        actorUserId: user.sub,
      },
      user.permissions,
    );
    this.events.publish('payment_received', 'created', { schema, entityId: payment.id, actorUserId: user.sub });
    return paymentWithAllocationsToDto(payment);
  }

  /**
   * The one-way door — and the one action in this whole module that
   * does NOT call `this.events.publish()`. Posting writes its
   * integration event to the Outbox inside PaymentsReceivedService.post()
   * itself, atomically with the status flip (CLAUDE.md §2.7); publishing
   * it here, after the fact, the way every other confirm/select action
   * does would reintroduce exactly the "might silently never happen"
   * risk Outbox exists to remove. OutboxDispatcherService (shared/outbox/)
   * is what actually puts 'sales.payment_received.posted' on the Event
   * Bus, on its own schedule.
   */
  @Post(':id/post')
  @RequirePermissions(S.paymentsPost)
  async post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<PaymentReceivedWithAllocationsDto> {
    const db = this.connections.getClient(schema);
    const payment = await this.service.post(db, id, schema, user.sub);
    return paymentWithAllocationsToDto(payment);
  }

  /**
   * Applies this (already posted) payment's unallocated remainder to
   * one or more additional sales invoices — closes the gap
   * PaymentsReceivedService's class comment used to flag as deferred.
   * Like post(), this does NOT call this.events.publish(): the new
   * allocation rows are written to the Outbox atomically inside
   * PaymentsReceivedService.allocate() itself (CLAUDE.md §2.7).
   */
  @Post(':id/allocate')
  @RequirePermissions(S.paymentsPost)
  async allocate(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(allocatePaymentReceivedSchema)) body: AllocatePaymentReceivedDto,
  ): Promise<PaymentReceivedWithAllocationsDto> {
    const db = this.connections.getClient(schema);
    const payment = await this.service.allocate(
      db,
      id,
      schema,
      user.sub,
      body.allocations.map((allocation) => ({
        ...allocation,
        allocatedAmount: moneyFromDto(allocation.allocatedAmount),
      })),
    );
    return paymentWithAllocationsToDto(payment);
  }

  /** Gap #95: who collected the money (null = nobody); not on a cancelled receipt. */
  @Patch(':id/collector')
  @RequirePermissions(S.paymentsPost)
  async setCollector(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(setPaymentCollectorSchema)) body: SetPaymentCollectorDto,
  ): Promise<PaymentReceivedDto> {
    // A rep limited to their own records may only name themselves.
    const scope = salesScopeOf(user);
    if (scope && body.salesRepId !== scope.repId) {
      throw new ForbiddenException({ statusCode: 403, code: 'SALES.SCOPE_DENIED', message: formatArMessage('SALES.SCOPE_DENIED') });
    }
    const db = this.connections.getClient(schema);
    const { before, after } = await this.service.setCollector(db, id, body.salesRepId);
    this.events.publish('payment_received', 'updated', {
      schema,
      entityId: id,
      actorUserId: user.sub,
      metadata: { collectedByRepId: { from: before.collectedByRepId, to: after.collectedByRepId } },
    });
    return withCollectorName(db, paymentToDto(after));
  }

  @Post(':id/cancel')
  @RequirePermissions(S.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<PaymentReceivedDto> {
    const db = this.connections.getClient(schema);
    const payment = await this.service.cancel(db, id);
    this.events.publish('payment_received', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return paymentToDto(payment);
  }

  /** Voids a posted receipt: reversing entry on the void date, its invoices reopen (#87). */
  @Post(':id/void')
  @RequirePermissions(S.cancel)
  async void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(voidPaymentSchema)) body: VoidPaymentDto,
  ): Promise<PaymentReceivedWithAllocationsDto> {
    const db = this.connections.getClient(schema);
    // No events.publish(): the service writes 'sales.payment_received.voided' to the Outbox (§2.7).
    const payment = await this.service.void(db, id, body, { schema, actorUserId: user.sub });
    return paymentWithAllocationsToDto(payment);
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
    this.events.publish('payment_received', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
