import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  collectionsReportQuerySchema,
  type CollectionsReportDto,
  type CollectionsReportQueryDto,
  salesAnalysisQuerySchema,
  saveSalesRepSchema,
  type SalesAnalysisQueryDto,
  type SalesAnalysisReportDto,
  type SalesRepDto,
  type SaveSalesRepDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { SalesRepsService } from '../application/services/sales-reps.service';
import { SalesAnalysisService } from '../application/services/sales-analysis.service';
import { CollectionsReportService } from '../application/services/collections-report.service';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { salesScopeOf } from '../../../shared/sales-scope/sales-scope';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';

/** Sales representatives (المندوبين) and the sales analysis report. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@AuditChanges('sales', 'sales_rep', { table: 'sales_reps' })
@Controller()
export class SalesRepsController {
  constructor(
    private readonly reps: SalesRepsService,
    private readonly analysis: SalesAnalysisService,
    private readonly collections: CollectionsReportService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get('sales-reps')
  @RequireFeature(FEATURE_KEYS.SALES_REPS)
  @RequireAnyPermission(S.view, S.posUse)
  list(@CurrentTenantSchema() schema: string): Promise<SalesRepDto[]> {
    return this.reps.list(this.connections.getClient(schema));
  }

  @Get('sales-reps/:id')
  @RequireFeature(FEATURE_KEYS.SALES_REPS)
  @RequireAnyPermission(S.view, S.posUse)
  getById(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<SalesRepDto> {
    return this.reps.getById(this.connections.getClient(schema), id);
  }

  @Post('sales-reps')
  @RequireFeature(FEATURE_KEYS.SALES_REPS)
  @RequirePermissions(S.settingsManage)
  create(
    @CurrentTenantSchema() schema: string,
    @Body(new ZodValidationPipe(saveSalesRepSchema)) body: SaveSalesRepDto,
  ): Promise<SalesRepDto> {
    return this.reps.save(this.connections.getClient(schema), null, body);
  }

  @Put('sales-reps/:id')
  @RequireFeature(FEATURE_KEYS.SALES_REPS)
  @RequirePermissions(S.settingsManage)
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(saveSalesRepSchema)) body: SaveSalesRepDto,
  ): Promise<SalesRepDto> {
    return this.reps.save(this.connections.getClient(schema), id, body);
  }

  @Delete('sales-reps/:id')
  @RequireFeature(FEATURE_KEYS.SALES_REPS)
  @RequirePermissions(S.settingsManage)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    await this.reps.delete(this.connections.getClient(schema), id);
  }

  @Get('sales-reports/analysis')
  @RequirePermissions(S.reportsView)
  analysisReport(
    @CurrentTenantSchema() schema: string,
    @Query(new ZodValidationPipe(salesAnalysisQuerySchema)) query: SalesAnalysisQueryDto,
  ): Promise<SalesAnalysisReportDto> {
    return this.analysis.report(this.connections.getClient(schema), query);
  }

  /** Collections per rep (gap #95): a rep limited to their own records sees only their own row. */
  @Get('sales-reports/collections')
  @RequireFeature(FEATURE_KEYS.SALES_REPS)
  @RequirePermissions(S.reportsView)
  collectionsReport(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(collectionsReportQuerySchema)) query: CollectionsReportQueryDto,
  ): Promise<CollectionsReportDto> {
    const scope = salesScopeOf(user);
    return this.collections.report(this.connections.getClient(schema), query, scope ? scope.repId : undefined);
  }
}
