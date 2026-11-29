import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  chequeCorrectionSchema,
  updateChequeDetailsSchema,
  type ChequeCorrectionDto,
  type ChequeHistoryEventDto,
  type UpdateChequeDetailsDto,
  chequeDateSchema,
  collectChequeSchema,
  type ChequeDateDto,
  type CollectChequeDto,
  type ReceivedChequeDto,
  documentPageQuerySchema,
  LIST_PAGE_DEFAULT_SIZE,
  type ChequeSummaryDto,
  type DocumentPageDto,
  type DocumentPageQueryDto,
} from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage } from '../../../shared/list-scope/paged-documents';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { ReceivedChequesService } from '../application/services/received-cheques.service';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

/** أوراق القبض: received cheques and their collection / bounce. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.CHEQUES)
@AuditedByEvents('collect / bounce / undo-collection / represent write sales.cheque.* Outbox events; details has @AuditAction')
@Controller('cheques/received')
export class ReceivedChequesController {
  constructor(
    private readonly service: ReceivedChequesService,
    private readonly connections: TenantConnectionManager,
  ) {}

  /** The cards: in hand, due this week, overdue — branch and reps' own-records limits applied (gap #59). */
  @Get('summary')
  @RequirePermissions(S.view)
  async summary(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload): Promise<ChequeSummaryDto[]> {
    const db = this.connections.getClient(schema);
    return this.service.summary(db, await listScopeOf(db, user));
  }

  /** With `limit`: one page of the filtered cheques (gap #59), scoped in SQL. Without: the plain list (a customer's cheques). */
  @Get()
  @RequirePermissions(S.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) query: DocumentPageQueryDto,
    @Query('status') status?: string,
    @Query('customerId') customerId?: string,
  ): Promise<ReceivedChequeDto[] | DocumentPageDto<ReceivedChequeDto>> {
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const db = this.connections.getClient(schema);
      return this.service.page(db, documentFiltersOf(query), await listScopeOf(db, user), paging);
    }
    return this.service.list(this.connections.getClient(schema), { status: status || undefined, customerId: customerId || undefined });
  }

  @Post(':id/collect')
  @RequirePermissions(S.paymentsPost)
  @HttpCode(HttpStatus.NO_CONTENT)
  async collect(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(collectChequeSchema)) body: CollectChequeDto,
  ): Promise<void> {
    await this.service.collect(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub });
  }

  @Post(':id/bounce')
  @RequirePermissions(S.paymentsPost)
  @HttpCode(HttpStatus.NO_CONTENT)
  async bounce(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(chequeDateSchema)) body: ChequeDateDto,
  ): Promise<void> {
    await this.service.bounce(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub });
  }

  /** Gap #46: a collection recorded by mistake — the cheque is in hand again, the money leaves the bank. */
  @Post(':id/undo-collection')
  @RequirePermissions(S.paymentsPost)
  @HttpCode(HttpStatus.NO_CONTENT)
  async undoCollection(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(chequeCorrectionSchema)) body: ChequeCorrectionDto,
  ): Promise<void> {
    await this.service.undoCollection(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub });
  }

  /** Gap #46: a bounced cheque presented again — in hand, the receipt counts again. */
  @Post(':id/represent')
  @RequirePermissions(S.paymentsPost)
  @HttpCode(HttpStatus.NO_CONTENT)
  async represent(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(chequeCorrectionSchema)) body: ChequeCorrectionDto,
  ): Promise<void> {
    await this.service.represent(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub });
  }

  /** Gap #46: number / bank / due date while in hand. */
  @Patch(':id/details')
  @RequirePermissions(S.paymentsPost)
  @AuditAction('sales', 'received_cheque', { table: 'payments_received' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async updateDetails(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateChequeDetailsSchema)) body: UpdateChequeDetailsDto,
  ): Promise<void> {
    await this.service.updateDetails(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub });
  }

  @Get(':id/history')
  @RequirePermissions(S.view)
  history(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<ChequeHistoryEventDto[]> {
    return this.service.history(this.connections.getClient(schema), id);
  }
}
