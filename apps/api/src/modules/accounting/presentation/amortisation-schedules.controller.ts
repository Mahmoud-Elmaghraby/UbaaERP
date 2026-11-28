import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  saveAmortisationScheduleSchema,
  type AmortisationRunResultDto,
  type AmortisationScheduleDetailDto,
  type AmortisationScheduleDto,
  type SaveAmortisationScheduleDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { AmortisationSchedulesService } from '../application/services/amortisation-schedules.service';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';

const postDueSchema = z.object({ scheduleId: z.string().uuid().optional() });

/** مصروفات مقدمة وإيرادات مؤجلة. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireAnyPermission('accounting.view', 'accounting.manage', 'accounting.periods')
@RequireFeature(FEATURE_KEYS.ACCOUNTING)
@AuditChanges('accounting', 'amortisation_schedule', { table: 'amortisation_schedules' })
@Controller('amortisation-schedules')
export class AmortisationSchedulesController {
  constructor(
    private readonly service: AmortisationSchedulesService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  list(@CurrentTenantSchema() schema: string): Promise<AmortisationScheduleDto[]> {
    return this.service.list(this.connections.getClient(schema));
  }

  /** Posts every month that has ended (all schedules, or one); the scheduler does the same on its own. */
  @RequirePermissions('accounting.manage')
  @Post('post-due')
  postDue(
    @CurrentTenantSchema() schema: string,
    @Body(new ZodValidationPipe(postDueSchema)) body: { scheduleId?: string },
  ): Promise<AmortisationRunResultDto> {
    return this.service.postDue(this.connections.getClient(schema), undefined, body.scheduleId);
  }

  @Get(':id')
  get(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<AmortisationScheduleDetailDto> {
    return this.service.get(this.connections.getClient(schema), id);
  }

  @RequirePermissions('accounting.manage')
  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @Body(new ZodValidationPipe(saveAmortisationScheduleSchema)) body: SaveAmortisationScheduleDto,
  ): Promise<AmortisationScheduleDetailDto> {
    return this.service.save(this.connections.getClient(schema), null, body);
  }

  @RequirePermissions('accounting.manage')
  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(saveAmortisationScheduleSchema)) body: SaveAmortisationScheduleDto,
  ): Promise<AmortisationScheduleDetailDto> {
    return this.service.save(this.connections.getClient(schema), id, body);
  }

  @RequirePermissions('accounting.manage')
  @Post(':id/activate')
  activate(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<AmortisationScheduleDetailDto> {
    return this.service.activate(this.connections.getClient(schema), id);
  }

  @RequirePermissions('accounting.manage')
  @Post(':id/cancel')
  cancel(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<AmortisationScheduleDetailDto> {
    return this.service.cancel(this.connections.getClient(schema), id);
  }

  @RequirePermissions('accounting.manage')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    await this.service.delete(this.connections.getClient(schema), id);
  }
}
