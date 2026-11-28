import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  rfqSchema,
  rfqWithDetailsSchema,
  createRfqSchema,
  updateRfqSchema,
  type RfqDto,
  type RfqWithDetailsDto,
  type CreateRfqDto,
  type UpdateRfqDto,
} from '@erp-platform/contracts';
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
import { RfqsService } from '../application/services/rfqs.service';
import { PurchasesEventPublisher } from '../infrastructure/events/purchases-event-publisher';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

/** Optional document-chain module — gated by PlanFeatureGuard (PURCHASES_RFQ). */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.PURCHASES_RFQ)
@AuditedByEvents('every write publishes a purchases.rfq event')
@Controller('rfqs')
export class RfqsController {
  constructor(
    private readonly service: RfqsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: PurchasesEventPublisher,
  ) {}

  @Get()
  @RequirePermissions(PU.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) pageQuery: DocumentPageQueryDto,
  ): Promise<RfqDto[] | DocumentPageDto<RfqDto>> {
    // With `limit`: one page of the filtered list (gap #59), branch limits applied in SQL. Without: the plain list.
    const paging = requestedPage(pageQuery, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const pageDb = this.connections.getClient(schema);
      const page = await this.service.page(pageDb, documentFiltersOf(pageQuery), await listScopeOf(pageDb, user), paging);
      return toDocumentPageDto(page, page.rows.map(((r) => rfqSchema.parse(r))), paging);
    }
    const db = this.connections.getClient(schema);
    const rfqs = await this.service.list(db);
    return rfqs.map((r) => rfqSchema.parse(r));
  }

  @Get(':id')
  @RequirePermissions(PU.view)
  async getById(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<RfqWithDetailsDto> {
    const db = this.connections.getClient(schema);
    const rfq = await this.service.getById(db, id);
    return rfqWithDetailsSchema.parse(rfq);
  }

  @Post()
  @RequirePermissions(PU.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createRfqSchema)) body: CreateRfqDto,
  ): Promise<RfqWithDetailsDto> {
    const db = this.connections.getClient(schema);
    const rfq = await this.service.create(db, body);
    this.events.publish('rfq', 'created', { schema, entityId: rfq.id, actorUserId: user.sub });
    return rfqWithDetailsSchema.parse(rfq);
  }

  @Patch(':id')
  @RequirePermissions(PU.create)
  async update(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateRfqSchema)) body: UpdateRfqDto,
  ): Promise<RfqWithDetailsDto> {
    const db = this.connections.getClient(schema);
    const rfq = await this.service.update(db, id, body);
    this.events.publish('rfq', 'updated', { schema, entityId: id, actorUserId: user.sub });
    return rfqWithDetailsSchema.parse(rfq);
  }

  @Post(':id/send')
  @RequirePermissions(PU.create)
  async send(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<RfqDto> {
    const db = this.connections.getClient(schema);
    const rfq = await this.service.send(db, id);
    this.events.publish('rfq', 'sent', { schema, entityId: id, actorUserId: user.sub });
    return rfqSchema.parse(rfq);
  }

  @Post(':id/cancel')
  @RequirePermissions(PU.cancel)
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<RfqDto> {
    const db = this.connections.getClient(schema);
    const rfq = await this.service.cancel(db, id);
    this.events.publish('rfq', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return rfqSchema.parse(rfq);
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
    this.events.publish('rfq', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
