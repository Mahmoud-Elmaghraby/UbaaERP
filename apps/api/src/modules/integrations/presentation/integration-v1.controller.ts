import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import {
  INTEGRATION_DEFAULT_PRICE_LIST,
  integrationCreateSalesOrderSchema,
  type IntegrationCreateSalesOrderInput,
  type IntegrationSalesOrderDto,
  integrationCustomerSearchQuerySchema,
  integrationDeltaQuerySchema,
  integrationStatementQuerySchema,
  type IntegrationBranchDto,
  type IntegrationCatalogPageDto,
  type IntegrationCustomerContextDto,
  type IntegrationCustomerSearchQuery,
  type IntegrationCustomerSummaryDto,
  type IntegrationDeltaQuery,
  type IntegrationOpenInvoiceDto,
  type IntegrationPricePageDto,
  type IntegrationScope,
  type IntegrationStatementDto,
  type IntegrationStatementQuery,
  type IntegrationWhoAmIDto,
  type PrintResponseDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { NoAudit } from '../../../shared/audit/audit-changes.interceptor';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { IntegrationOrdersService } from '../application/integration-orders.service';
import { IntegrationReadService } from '../application/integration-read.service';
import { CurrentIntegration } from './current-integration.decorator';
import { IntegrationKeyGuard, RequireIntegrationScope, type IntegrationPrincipal } from './integration-key.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `/integration/v1` (storefront plan §4.3): the API an outside system calls with an integration key — never a user
 * JWT. Rate-limited per caller. Every data route names the scope it needs; the tenant comes from the key only.
 */
@UseGuards(ThrottlerGuard, IntegrationKeyGuard)
@Throttle({ default: { limit: 300, ttl: 60_000 } })
@Controller('integration/v1')
export class IntegrationV1Controller {
  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly reads: IntegrationReadService,
    private readonly orders: IntegrationOrdersService,
  ) {}

  /**
   * A DRAFT sales order priced by the ERP's own rules. Idempotency-Key is required: the same key again returns the
   * first order (200) and creates nothing; a new order is 201.
   */
  @Post('sales-orders')
  @HttpCode(201)
  @RequireIntegrationScope('orders:write')
  @NoAudit('no user behind a key: IntegrationOrdersService writes the audit row with the integration key id')
  async createOrder(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(integrationCreateSalesOrderSchema)) body: IntegrationCreateSalesOrderInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IntegrationSalesOrderDto> {
    const key = idempotencyKey?.trim() ?? '';
    if (key.length < 8 || key.length > 200) {
      throw new BadRequestException({ code: 'INTEGRATION.IDEMPOTENCY_KEY_REQUIRED', message: 'An Idempotency-Key header (8–200 characters) is required.' });
    }
    const { order, created } = await this.orders.create(this.connections.getClient(principal.schema), principal.schema, body, key, principal.keyId);
    if (!created) res.status(200);
    return order;
  }

  @Get('sales-orders/:id')
  @RequireIntegrationScope('orders:read')
  getOrder(@CurrentIntegration() principal: IntegrationPrincipal, @Param('id', new ParseUUIDPipe()) id: string): Promise<IntegrationSalesOrderDto> {
    return this.orders.get(this.connections.getClient(principal.schema), id);
  }

  /** The order's posted invoices (none until staff invoice it). */
  @Get('sales-orders/:id/invoices')
  @RequireIntegrationScope('orders:read')
  orderInvoices(@CurrentIntegration() principal: IntegrationPrincipal, @Param('id', new ParseUUIDPipe()) id: string): Promise<IntegrationOpenInvoiceDto[]> {
    return this.reads.orderInvoices(this.connections.getClient(principal.schema), id);
  }

  @Get('me')
  me(@CurrentIntegration() principal: IntegrationPrincipal): IntegrationWhoAmIDto {
    return { tenantName: principal.tenantName, keyName: principal.keyName, scopes: principal.scopes as IntegrationScope[] };
  }

  @Get('catalog')
  @RequireIntegrationScope('catalog:read')
  catalog(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Query(new ZodValidationPipe(integrationDeltaQuerySchema)) query: IntegrationDeltaQuery,
  ): Promise<IntegrationCatalogPageDto> {
    return this.reads.catalog(this.connections.getClient(principal.schema), query);
  }

  /** `:id` = a sale price list id, or `default` for the tenant's normal prices. */
  @Get('price-lists/:id/prices')
  @RequireIntegrationScope('catalog:read')
  prices(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Param('id') id: string,
    @Query(new ZodValidationPipe(integrationDeltaQuerySchema)) query: IntegrationDeltaQuery,
  ): Promise<IntegrationPricePageDto> {
    if (id !== INTEGRATION_DEFAULT_PRICE_LIST && !UUID.test(id)) {
      throw new BadRequestException({ code: 'VALIDATION.INVALID_INPUT', message: 'id must be a price list id or "default".' });
    }
    return this.reads.prices(this.connections.getClient(principal.schema), id === INTEGRATION_DEFAULT_PRICE_LIST ? null : id, query);
  }

  @Get('branches')
  @RequireIntegrationScope('catalog:read')
  branches(@CurrentIntegration() principal: IntegrationPrincipal): Promise<IntegrationBranchDto[]> {
    return this.reads.branches(this.connections.getClient(principal.schema));
  }

  @Get('customers')
  @RequireIntegrationScope('customers:read')
  searchCustomers(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Query(new ZodValidationPipe(integrationCustomerSearchQuerySchema)) query: IntegrationCustomerSearchQuery,
  ): Promise<IntegrationCustomerSummaryDto[]> {
    return this.reads.searchCustomers(this.connections.getClient(principal.schema), query);
  }

  @Get('customers/:id/context')
  @RequireIntegrationScope('customers:read')
  customerContext(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<IntegrationCustomerContextDto> {
    return this.reads.customerContext(this.connections.getClient(principal.schema), id);
  }

  @Get('customers/:id/statement')
  @RequireIntegrationScope('statements:read')
  statement(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodValidationPipe(integrationStatementQuerySchema)) query: IntegrationStatementQuery,
  ): Promise<IntegrationStatementDto> {
    return this.reads.statement(this.connections.getClient(principal.schema), id, query);
  }

  /** One posted invoice of this customer, as the ERP prints it. */
  @Get('customers/:id/invoices/:invoiceId/print')
  @RequireIntegrationScope('statements:read')
  invoicePrint(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ): Promise<PrintResponseDto> {
    return this.reads.customerInvoicePrint(this.connections.getClient(principal.schema), id, invoiceId);
  }

  @Get('customers/:id/open-invoices')
  @RequireIntegrationScope('statements:read')
  openInvoices(
    @CurrentIntegration() principal: IntegrationPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<IntegrationOpenInvoiceDto[]> {
    return this.reads.openInvoices(this.connections.getClient(principal.schema), id);
  }
}
