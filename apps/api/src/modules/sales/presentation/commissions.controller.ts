import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  adjustCommissionLineSchema,
  commissionMonthSchema,
  commissionSheetQuerySchema,
  copyRepTargetsSchema,
  createCommissionSheetSchema,
  payCommissionsSchema,
  saveCommissionPlanSchema,
  saveRepTargetsSchema,
  voidCommissionSchema,
  type AdjustCommissionLineDto,
  type CommissionDocumentDto,
  type CommissionPlanDto,
  type CommissionSheetDto,
  type CommissionSheetQueryDto,
  type CommissionSheetSummaryDto,
  type CopyRepTargetsDto,
  type CreateCommissionSheetDto,
  type PayCommissionsDto,
  type RepTargetsDto,
  type SaveCommissionPlanDto,
  type SaveRepTargetsDto,
  type VoidCommissionDto,
  type DocumentPageDto,
  LIST_PAGE_DEFAULT_SIZE,
} from '@erp-platform/contracts';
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
import { AuditChanges, AuditEntity, NoAudit } from '../../../shared/audit/audit-changes.interceptor';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { CommissionPlansService } from '../application/services/commission-plans.service';
import { CommissionSheetsService } from '../application/services/commission-sheets.service';

const VIEW = [S.commissionsView, S.commissionsManage, S.commissionsApprove] as const;

/**
 * Reps' commissions (migration 0157): plans, monthly targets and the monthly commission sheet.
 * Approving, voiding and paying are audited through their outbox events (sales.commission*).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.SALES_REPS)
@AuditChanges('sales', 'commission_sheet', { table: 'commission_sheets' })
@Controller()
export class CommissionsController {
  constructor(
    private readonly plans: CommissionPlansService,
    private readonly sheets: CommissionSheetsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  // ── plans ────────────────────────────────────────────────────────────────

  @Get('commission-plans')
  @RequireAnyPermission(...VIEW, S.settingsManage)
  listPlans(@CurrentTenantSchema() schema: string): Promise<CommissionPlanDto[]> {
    return this.plans.listPlans(this.connections.getClient(schema));
  }

  @Post('commission-plans')
  @RequirePermissions(S.commissionsManage)
  @AuditEntity('commission_plan', { table: 'commission_plans', children: [{ table: 'commission_plan_tiers', parentKey: 'plan_id', key: ['from_percent'], name: 'tier' }] })
  createPlan(@CurrentTenantSchema() schema: string, @Body(new ZodValidationPipe(saveCommissionPlanSchema)) body: SaveCommissionPlanDto): Promise<CommissionPlanDto> {
    return this.plans.savePlan(this.connections.getClient(schema), null, body);
  }

  @Put('commission-plans/:id')
  @RequirePermissions(S.commissionsManage)
  @AuditEntity('commission_plan', { table: 'commission_plans', children: [{ table: 'commission_plan_tiers', parentKey: 'plan_id', key: ['from_percent'], name: 'tier' }] })
  updatePlan(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(saveCommissionPlanSchema)) body: SaveCommissionPlanDto,
  ): Promise<CommissionPlanDto> {
    return this.plans.savePlan(this.connections.getClient(schema), id, body);
  }

  @Delete('commission-plans/:id')
  @RequirePermissions(S.commissionsManage)
  @AuditEntity('commission_plan', { table: 'commission_plans' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async deletePlan(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.plans.deletePlan(this.connections.getClient(schema), id);
  }

  // ── monthly targets ──────────────────────────────────────────────────────

  @Get('commission-targets')
  @RequireAnyPermission(...VIEW)
  targets(@CurrentTenantSchema() schema: string, @Query('month', new ZodValidationPipe(commissionMonthSchema)) month: string): Promise<RepTargetsDto> {
    return this.plans.targets(this.connections.getClient(schema), month);
  }

  @Put('commission-targets')
  @RequirePermissions(S.commissionsManage)
  @AuditEntity('rep_targets', { action: 'targets_saved' })
  saveTargets(@CurrentTenantSchema() schema: string, @Body(new ZodValidationPipe(saveRepTargetsSchema)) body: SaveRepTargetsDto): Promise<RepTargetsDto> {
    return this.plans.saveTargets(this.connections.getClient(schema), body);
  }

  @Post('commission-targets/copy')
  @RequirePermissions(S.commissionsManage)
  @AuditEntity('rep_targets', { action: 'targets_copied' })
  copyTargets(@CurrentTenantSchema() schema: string, @Body(new ZodValidationPipe(copyRepTargetsSchema)) body: CopyRepTargetsDto): Promise<RepTargetsDto> {
    return this.plans.copyTargets(this.connections.getClient(schema), body);
  }

  // ── commission sheets ────────────────────────────────────────────────────

  @Get('commission-sheets')
  @RequireAnyPermission(...VIEW)
  async listSheets(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(commissionSheetQuerySchema)) query: CommissionSheetQueryDto,
  ): Promise<CommissionSheetSummaryDto[] | DocumentPageDto<CommissionSheetSummaryDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59). Without: the plain list (a year / status; scripts and tests).
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.sheets.page(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.sheets.list(db, query);
  }

  @Get('commission-sheets/:id')
  @RequireAnyPermission(...VIEW)
  getSheet(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<CommissionSheetDto> {
    return this.sheets.get(this.connections.getClient(schema), id);
  }

  @Get('commission-sheets/:id/lines/:lineId/documents')
  @RequireAnyPermission(...VIEW)
  lineDocuments(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
  ): Promise<CommissionDocumentDto[]> {
    return this.sheets.lineDocuments(this.connections.getClient(schema), id, lineId);
  }

  @Post('commission-sheets')
  @RequirePermissions(S.commissionsManage)
  createSheet(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createCommissionSheetSchema)) body: CreateCommissionSheetDto,
  ): Promise<CommissionSheetDto> {
    return this.sheets.create(this.connections.getClient(schema), body, user.sub);
  }

  @Post('commission-sheets/:id/recalculate')
  @RequirePermissions(S.commissionsManage)
  recalculate(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<CommissionSheetDto> {
    return this.sheets.recalculate(this.connections.getClient(schema), id);
  }

  @Patch('commission-sheets/:id/lines/:lineId')
  @RequirePermissions(S.commissionsManage)
  @AuditEntity('commission_sheet', {
    idParam: 'id',
    children: [{ table: 'commission_sheet_lines', parentKey: 'sheet_id', key: ['sales_rep_id'], name: 'line' }],
    action: 'line_adjusted',
  })
  adjustLine(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body(new ZodValidationPipe(adjustCommissionLineSchema)) body: AdjustCommissionLineDto,
  ): Promise<CommissionSheetDto> {
    return this.sheets.adjustLine(this.connections.getClient(schema), id, lineId, body);
  }

  @Delete('commission-sheets/:id')
  @RequirePermissions(S.commissionsManage)
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSheet(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.sheets.deleteDraft(this.connections.getClient(schema), id);
  }

  @Post('commission-sheets/:id/approve')
  @NoAudit('the service emits the sales.commission_sheet.approved Outbox event')
  @RequirePermissions(S.commissionsApprove)
  approve(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id', new ParseUUIDPipe()) id: string): Promise<CommissionSheetDto> {
    return this.sheets.approve(this.connections.getClient(schema), id, { schema, userId: user.sub });
  }

  @Post('commission-sheets/:id/void')
  @NoAudit('the service emits the sales.commission_sheet.voided Outbox event')
  @RequirePermissions(S.commissionsApprove)
  voidSheet(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(voidCommissionSchema)) body: VoidCommissionDto,
  ): Promise<CommissionSheetDto> {
    return this.sheets.void(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  @Post('commission-sheets/:id/pay')
  @NoAudit('the service emits the sales.commission.paid Outbox event')
  @RequirePermissions(S.commissionsManage)
  @CheckDocumentDates('date')
  pay(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(payCommissionsSchema)) body: PayCommissionsDto,
  ): Promise<CommissionSheetDto> {
    return this.sheets.pay(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  @Post('commission-sheets/:id/payments/:paymentId/void')
  @NoAudit('the service emits the sales.commission.payment_voided Outbox event')
  @RequirePermissions(S.commissionsManage)
  voidPayment(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('paymentId', new ParseUUIDPipe()) paymentId: string,
    @Body(new ZodValidationPipe(voidCommissionSchema)) body: VoidCommissionDto,
  ): Promise<CommissionSheetDto> {
    return this.sheets.voidPayment(this.connections.getClient(schema), id, paymentId, body, { schema, userId: user.sub });
  }
}
