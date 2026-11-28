import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  purchaseInvoiceSchema,
  purchaseInvoiceWithLinesSchema,
  createPurchaseInvoiceSchema,
  updatePurchaseInvoiceSchema,
  voidPaymentSchema,
  type VoidPaymentDto,
  type PurchaseInvoiceDto,
  type PurchaseInvoiceWithLinesDto,
  type CreatePurchaseInvoiceDto,
  type UpdatePurchaseInvoiceDto,
} from '@erp-platform/contracts';
import type { CreatePurchaseInvoiceInput, PurchaseInvoice, PurchaseInvoiceWithLines } from '../domain/purchase-invoice.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PURCHASES_PERMISSIONS as PU } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { PurchaseInvoiceVoidService } from '../application/services/purchase-invoice-void.service';
import { PurchaseInvoicesService } from '../application/services/purchase-invoices.service';
import { PurchasesEventPublisher } from '../infrastructure/events/purchases-event-publisher';
import { moneyFromDto, moneyToDto, discountFromDto, discountToDto } from './money.mapper';
import { totalsToDto } from '../../../shared/taxes/line-tax-snapshot';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import type { PurchaseLimitsCheckDto } from '@erp-platform/contracts';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { PurchaseInvoiceRegisterService, type PurchaseInvoiceRegisterFilters } from '../application/services/purchase-invoice-register.service';
import { LIST_PAGE_DEFAULT_SIZE, purchaseInvoiceRegisterQuerySchema, type PurchaseInvoiceRegisterPageDto, type PurchaseInvoiceRegisterQueryDto, type PurchaseInvoiceRegisterRowDto } from '@erp-platform/contracts';

function invoiceInputFromDto(body: CreatePurchaseInvoiceDto): CreatePurchaseInvoiceInput {
  return {
    ...discountFromDto(body),
    lines: body.lines?.map((line) => ({
      ...discountFromDto(line),
      unitPrice: line.unitPrice ? moneyFromDto(line.unitPrice) : undefined,
    })),
    directLines: body.directLines?.map((line) => ({
      ...discountFromDto(line),
      unitPrice: moneyFromDto(line.unitPrice),
    })),
  };
}

function invoiceToDto(invoice: PurchaseInvoice): PurchaseInvoiceDto {
  return purchaseInvoiceSchema.parse(discountToDto(invoice));
}

function invoiceWithLinesToDto(invoice: PurchaseInvoiceWithLines): PurchaseInvoiceWithLinesDto {
  return purchaseInvoiceWithLinesSchema.parse({
    ...discountToDto(invoice),
    lines: invoice.lines.map((line) => ({
      ...discountToDto(line),
      unitPrice: moneyToDto(line.unitPrice),
      netAmount: moneyToDto(line.netAmount),
    })),
    ...totalsToDto(invoice),
    discountAmount: moneyToDto(invoice.discountAmount),
  });
}

/**
 * No PlanFeatureGuard: intentionally excluded — the invoice is the one
 * mandatory document in the Purchases chain and is deliberately never
 * gate-able (see feature-catalog.ts's class comment).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditedByEvents('every write publishes a purchases.purchase_invoice event (post through the Outbox)')
@Controller('purchase-invoices')
export class PurchaseInvoicesController {
  constructor(
    private readonly service: PurchaseInvoicesService,
    private readonly connections: TenantConnectionManager,
    private readonly events: PurchasesEventPublisher,
    private readonly voids: PurchaseInvoiceVoidService,
    private readonly register: PurchaseInvoiceRegisterService,
  ) {}

  /**
   * Purchase invoices with supplier and money state (gap #83). With `limit`: one page of the whole filtered result,
   * its count and money totals (the invoices list). Without: the plain list. Branch limits are applied in the query.
   */
  @Get('register')
  @RequirePermissions(PU.view)
  async invoiceRegister(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(purchaseInvoiceRegisterQuerySchema)) query: PurchaseInvoiceRegisterQueryDto,
  ): Promise<PurchaseInvoiceRegisterRowDto[] | PurchaseInvoiceRegisterPageDto> {
    const db = this.connections.getClient(schema);
    const filters: PurchaseInvoiceRegisterFilters = {
      supplierId: query.supplierId,
      status: query.status,
      openOnly: query.openOnly === 'true',
      fromDate: query.fromDate,
      toDate: query.toDate,
      branchId: query.branchId,
      q: query.q || undefined,
      sort: query.sort,
      scope: await listScopeOf(db, user),
    };
    if (query.limit === undefined && query.offset === undefined) return this.register.invoices(db, filters);
    return this.register.invoicePage(db, filters, { limit: query.limit ?? LIST_PAGE_DEFAULT_SIZE, offset: query.offset ?? 0 });
  }

  @Get()
  @RequirePermissions(PU.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @Query('purchaseOrderId') purchaseOrderId?: string,
  ): Promise<PurchaseInvoiceDto[]> {
    const db = this.connections.getClient(schema);
    const invoices = purchaseOrderId
      ? await this.service.listByPurchaseOrderId(db, purchaseOrderId)
      : await this.service.list(db);
    return invoices.map(invoiceToDto);
  }

  @Get(':id/limits-check')
  @RequirePermissions(PU.view)
  limitsCheck(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<PurchaseLimitsCheckDto> {
    return this.service.limitsCheck(this.connections.getClient(schema), id, user.permissions);
  }

  @Get(':id')
  @RequirePermissions(PU.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<PurchaseInvoiceWithLinesDto> {
    const db = this.connections.getClient(schema);
    const invoice = await this.service.getById(db, id);
    return invoiceWithLinesToDto(invoice);
  }

  @Post()
  @CheckDocumentDates('invoiceDate')
  @RequirePermissions(PU.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createPurchaseInvoiceSchema)) body: CreatePurchaseInvoiceDto,
  ): Promise<PurchaseInvoiceWithLinesDto> {
    const db = this.connections.getClient(schema);
    const invoice = await this.service.create(db, invoiceInputFromDto(body), schema);
    this.events.publish('purchase_invoice', 'created', { schema, entityId: invoice.id, actorUserId: user.sub });
    return invoiceWithLinesToDto(invoice);
  }

  /**
   * Edits a draft, sent whole as on create (gap #73). No lifecycle event to carry it, so the route is audited
   * field by field itself: header from → to, and each line added / removed / changed.
   */
  @Patch(':id')
  @CheckDocumentDates('invoiceDate')
  @RequirePermissions(PU.create)
  @AuditAction('purchases', 'purchase_invoice', {
    table: 'purchase_invoices',
    action: 'updated',
    children: [{ table: 'purchase_invoice_lines', parentKey: 'purchase_invoice_id', key: ['product_variant_id', 'unit_of_measure_id'], name: 'line' }],
  })
  async update(
    @CurrentTenantSchema() schema: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updatePurchaseInvoiceSchema)) body: UpdatePurchaseInvoiceDto,
  ): Promise<PurchaseInvoiceWithLinesDto> {
    const db = this.connections.getClient(schema);
    return invoiceWithLinesToDto(await this.service.update(db, id, invoiceInputFromDto(body), schema));
  }

  /**
   * The one-way door — and the one action in this whole module that
   * does NOT call `this.events.publish()`. Posting writes its
   * integration event to the Outbox inside PurchaseInvoicesService.post()
   * itself, atomically with the status flip (CLAUDE.md §2.7); publishing
   * it here, after the fact, the way every other confirm/select action
   * does would reintroduce exactly the "might silently never happen"
   * risk Outbox exists to remove. OutboxDispatcherService (shared/outbox/)
   * is what actually puts 'purchases.purchase_invoice.posted' on the
   * Event Bus, on its own schedule.
   */
  @Post(':id/post')
  @RequirePermissions(PU.post)
  async post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<PurchaseInvoiceWithLinesDto> {
    const db = this.connections.getClient(schema);
    const invoice = await this.service.post(db, id, schema, user.sub, { permissions: user.permissions });
    return invoiceWithLinesToDto(invoice);
  }

  @Post(':id/cancel')
  @RequirePermissions(PU.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<PurchaseInvoiceDto> {
    const db = this.connections.getClient(schema);
    const invoice = await this.service.cancel(db, id);
    this.events.publish('purchase_invoice', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return invoiceToDto(invoice);
  }

  /** Cancels a posted invoice by a full return + debit note (#69, migration 0144). */
  @Post(':id/void')
  @RequirePermissions(PU.cancel)
  async void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(voidPaymentSchema)) body: VoidPaymentDto,
  ): Promise<PurchaseInvoiceDto> {
    // No events.publish(): the return / debit note write their own outbox records (§2.7).
    return invoiceToDto(await this.voids.void(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub }));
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
    this.events.publish('purchase_invoice', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
