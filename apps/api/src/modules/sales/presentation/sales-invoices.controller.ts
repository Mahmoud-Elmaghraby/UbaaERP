import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import {
  salesInvoiceSchema,
  salesInvoiceWithLinesSchema,
  createSalesInvoiceSchema,
  postSalesInvoiceSchema,
  type PostSalesInvoiceDto,
  type SalesInvoiceDto,
  type SalesInvoiceWithLinesDto,
  type CreateSalesInvoiceDto,
  type SalesOrderInvoiceableDto,
} from '@erp-platform/contracts';
import type { SalesInvoice, SalesInvoiceWithLines } from '../domain/sales-invoice.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { SalesInvoicesService } from '../application/services/sales-invoices.service';
import { SalesInvoiceCollectService } from '../application/services/sales-invoice-collect.service';
import { assertFeatureOn } from '../../../shared/auth/assert-feature-on';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { INVENTORY_PERMISSIONS } from '../../../shared/auth/inventory-permissions';
import { vanByWarehouse, vanOfUser } from '../../../shared/vans/rep-vans';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { SalesRegisterService } from '../application/services/sales-register.service';
import type { SalesInvoiceRegisterRowDto, SalesLimitsCheckDto } from '@erp-platform/contracts';
import { SalesEventPublisher } from '../infrastructure/events/sales-event-publisher';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { totalsToDto } from '../../../shared/taxes/line-tax-snapshot';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import type { InvoiceRegisterFilters } from '../application/services/sales-register.service';
import { LIST_PAGE_DEFAULT_SIZE, salesInvoiceRegisterQuerySchema, type SalesInvoiceRegisterPageDto, type SalesInvoiceRegisterQueryDto } from '@erp-platform/contracts';

function invoiceToDto(invoice: SalesInvoice): SalesInvoiceDto {
  return salesInvoiceSchema.parse(invoice);
}

export function invoiceWithLinesToDto(invoice: SalesInvoiceWithLines): SalesInvoiceWithLinesDto {
  return salesInvoiceWithLinesSchema.parse({
    ...invoice,
    lines: invoice.lines.map((line) => ({
      ...line,
      unitPrice: moneyToDto(line.unitPrice),
      netAmount: moneyToDto(line.netAmount),
    })),
    ...totalsToDto(invoice),
  });
}

/**
 * No PlanFeatureGuard: intentionally excluded — the invoice is the one
 * mandatory document in the Sales chain and is deliberately never
 * gate-able (see feature-catalog.ts's class comment).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditedByEvents('every write publishes a sales.sales_invoice event (post through the Outbox)')
@Controller('sales-invoices')
export class SalesInvoicesController {
  constructor(
    private readonly service: SalesInvoicesService,
    private readonly connections: TenantConnectionManager,
    private readonly events: SalesEventPublisher,
    private readonly register: SalesRegisterService,
    private readonly collect: SalesInvoiceCollectService,
  ) {}

  /**
   * Invoices with customer and money state (paid / credited / outstanding / overdue). With `limit`: one page of the
   * whole filtered result, its count and money totals (the invoices list, gap #83). Without: the plain list for
   * pickers and the customer page. Branch and reps' own-records limits are applied in the query (gap #59).
   */
  @Get('register')
  @RequirePermissions(S.view)
  async invoiceRegister(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(salesInvoiceRegisterQuerySchema)) query: SalesInvoiceRegisterQueryDto,
  ): Promise<SalesInvoiceRegisterRowDto[] | SalesInvoiceRegisterPageDto> {
    const db = this.connections.getClient(schema);
    const filters: InvoiceRegisterFilters = {
      customerId: query.customerId,
      status: query.status,
      openOnly: query.openOnly === 'true',
      fromDate: query.fromDate,
      toDate: query.toDate,
      salesRepId: query.salesRepId,
      withoutRep: query.withoutRep === 'true',
      branchId: query.branchId,
      q: query.q || undefined,
      sort: query.sort,
      scope: await listScopeOf(db, user),
    };
    if (query.limit === undefined && query.offset === undefined) return this.register.invoices(db, filters);
    return this.register.invoicePage(db, filters, { limit: query.limit ?? LIST_PAGE_DEFAULT_SIZE, offset: query.offset ?? 0 });
  }

  @Get()
  @RequirePermissions(S.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @Query('salesOrderId') salesOrderId?: string,
  ): Promise<SalesInvoiceDto[]> {
    const db = this.connections.getClient(schema);
    const invoices = salesOrderId
      ? await this.service.listBySalesOrderId(db, salesOrderId)
      : await this.service.list(db);
    return invoices.map(invoiceToDto);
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

  /** What each line of a sales order can still be invoiced (gap #84: ordered or delivered policy). */
  @Get('invoiceable/:salesOrderId')
  @RequirePermissions(S.view)
  invoiceable(
    @CurrentTenantSchema() schema: string,
    @Param('salesOrderId', new ParseUUIDPipe()) salesOrderId: string,
  ): Promise<SalesOrderInvoiceableDto> {
    return this.service.invoiceable(this.connections.getClient(schema), schema, salesOrderId);
  }

  @Get(':id')
  @RequirePermissions(S.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
  ): Promise<SalesInvoiceWithLinesDto> {
    const db = this.connections.getClient(schema);
    const invoice = await this.service.getById(db, id);
    return invoiceWithLinesToDto(invoice);
  }

  @Post()
  @CheckDocumentDates('invoiceDate')
  @RequirePermissions(S.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createSalesInvoiceSchema)) body: CreateSalesInvoiceDto,
  ): Promise<SalesInvoiceWithLinesDto> {
    const db = this.connections.getClient(schema);
    const warehouseId = await this.vanSaleWarehouse(db, user, body);
    const invoice = await this.service.create(
      db,
      {
        ...body,
        warehouseId,
        lines: body.lines?.map((line) => ({
          ...line,
          unitPrice: line.unitPrice ? moneyFromDto(line.unitPrice) : undefined,
        })),
        directLines: body.directLines?.map((line) => ({
          ...line,
          unitPrice: moneyFromDto(line.unitPrice),
        })),
      },
      schema,
    );
    this.events.publish('sales_invoice', 'created', { schema, entityId: invoice.id, actorUserId: user.sub });
    return invoiceWithLinesToDto(invoice);
  }

  /**
   * The one-way door — and the one action in this whole module that
   * does NOT call `this.events.publish()`. Posting writes its
   * integration event to the Outbox inside SalesInvoicesService.post()
   * itself, atomically with the status flip (CLAUDE.md §2.7); publishing
   * it here, after the fact, the way every other confirm/select action
   * does would reintroduce exactly the "might silently never happen"
   * risk Outbox exists to remove. OutboxDispatcherService (shared/outbox/)
   * is what actually puts 'sales.sales_invoice.posted' on the Event Bus,
   * on its own schedule.
   */
  @Post(':id/post')
  @RequirePermissions(S.invoicesPost)
  async post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(postSalesInvoiceSchema)) body: PostSalesInvoiceDto,
  ): Promise<SalesInvoiceWithLinesDto> {
    const db = this.connections.getClient(schema);
    // «Collect now» (migration 0158 design): the receipt is the collector's work, so it needs that key too.
    if (body?.collect) {
      if (!user.permissions.includes(S.paymentsPost)) {
        throw new ForbiddenException(`Missing required permission(s): ${S.paymentsPost}.`);
      }
      if (body.collect.paymentMethod === 'check') assertFeatureOn(user, FEATURE_KEYS.CHEQUES);
      const invoice = await this.collect.postAndCollect(db, id, schema, { userId: user.sub, permissions: user.permissions }, {
        ...body.collect,
        amount: moneyFromDto(body.collect.amount),
      }, body.creditOverrideReason);
      return invoiceWithLinesToDto(invoice);
    }
    const invoice = await this.service.post(
      db,
      id,
      schema,
      user.sub,
      { canOverride: user.permissions.includes('sales.override_credit_limit'), overrideReason: body?.creditOverrideReason },
      { permissions: user.permissions },
    );
    return invoiceWithLinesToDto(invoice);
  }

  @Post(':id/cancel')
  @RequirePermissions(S.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<SalesInvoiceDto> {
    const db = this.connections.getClient(schema);
    const invoice = await this.service.cancel(db, id);
    this.events.publish('sales_invoice', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return invoiceToDto(invoice);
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
    this.events.publish('sales_invoice', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }

  /**
   * Migration 0158: a direct invoice from a rep's van needs the vans switch on, and a rep who holds a van sells
   * directly only from it (no warehouse given → his van). Orders for later delivery from a warehouse stay open to him.
   */
  private async vanSaleWarehouse(
    db: ReturnType<TenantConnectionManager['getClient']>,
    user: JwtAccessPayload,
    body: CreateSalesInvoiceDto,
  ): Promise<string | undefined> {
    if (body.salesOrderId) return body.warehouseId ?? undefined;
    const ownVan = user.permissions.includes(INVENTORY_PERMISSIONS.vanUse) ? await vanOfUser(db, user.sub) : null;
    const warehouseId = body.warehouseId ?? ownVan?.warehouseId ?? undefined;
    if (ownVan && warehouseId !== ownVan.warehouseId) {
      throw new BusinessRuleError(`A rep with a van sells directly from his van "${ownVan.warehouseName}".`, {
        code: 'VAN_SALE.OWN_VAN_ONLY',
        params: { van: ownVan.warehouseName },
      });
    }
    if (warehouseId && (await vanByWarehouse(db, warehouseId))) assertFeatureOn(user, FEATURE_KEYS.SALES_VANS);
    return warehouseId;
  }
}
