import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  createVehicleServiceRecordSchema,
  createVehicleServiceTypeSchema,
  updateVehicleServicePlanSchema,
  updateVehicleServiceTypeSchema,
  vehicleServiceRecordQuerySchema,
  voidVehicleServiceRecordSchema,
  type CreateVehicleServiceRecordDto,
  type CreateVehicleServiceTypeDto,
  type UpdateVehicleServicePlanDto,
  type UpdateVehicleServiceTypeDto,
  type VehicleServicePlanDto,
  type VehicleServiceRecordDto,
  type VehicleServiceRecordQueryDto,
  type VehicleServiceTypeDto,
  type VoidVehicleServiceRecordDto,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
} from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { FLEET_PERMISSIONS as F, ANY_FLEET_PERMISSION } from '../../../shared/auth/fleet-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';
import { VehicleMaintenanceService } from '../application/vehicle-maintenance.service';

const GUARDS = [JwtAuthGuard, PermissionsGuard, PlanFeatureGuard] as const;

/** Maintenance types (migration 0160): oil change, tyres… with default intervals. */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.manage)
@AuditChanges('fleet', 'vehicle_service_type', { table: 'vehicle_service_types' })
@Controller('vehicle-service-types')
export class VehicleServiceTypesController {
  constructor(
    private readonly service: VehicleMaintenanceService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  list(@CurrentTenantSchema() schema: string): Promise<VehicleServiceTypeDto[]> {
    return this.service.listTypes(this.connections.getClient(schema));
  }

  @Post()
  create(@CurrentTenantSchema() schema: string, @Body(new ZodValidationPipe(createVehicleServiceTypeSchema)) body: CreateVehicleServiceTypeDto): Promise<VehicleServiceTypeDto> {
    return this.service.createType(this.connections.getClient(schema), body);
  }

  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateVehicleServiceTypeSchema)) body: UpdateVehicleServiceTypeDto,
  ): Promise<VehicleServiceTypeDto> {
    return this.service.updateType(this.connections.getClient(schema), id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.service.deleteType(this.connections.getClient(schema), id);
  }
}

/** A vehicle's maintenance plan by id (created under /vehicles/:id/plans). */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.manage)
@AuditChanges('fleet', 'vehicle_service_plan', { table: 'vehicle_service_plans' })
@Controller('vehicle-service-plans')
export class VehicleServicePlansController {
  constructor(
    private readonly service: VehicleMaintenanceService,
    private readonly connections: TenantConnectionManager,
  ) {}

  /** Every plan of the fleet with its next due point. */
  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  list(@CurrentTenantSchema() schema: string): Promise<VehicleServicePlanDto[]> {
    return this.service.listPlans(this.connections.getClient(schema));
  }

  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateVehicleServicePlanSchema)) body: UpdateVehicleServicePlanDto,
  ): Promise<VehicleServicePlanDto> {
    return this.service.updatePlan(this.connections.getClient(schema), id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.service.deletePlan(this.connections.getClient(schema), id);
  }
}

/** The maintenance log (MS-). Recording / voiding needs fleet.services.manage. */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.servicesManage)
@AuditChanges('fleet', 'vehicle_service', { table: 'vehicle_services' })
@Controller('vehicle-services')
export class VehicleServicesController {
  constructor(
    private readonly service: VehicleMaintenanceService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(vehicleServiceRecordQuerySchema)) query: VehicleServiceRecordQueryDto,
  ): Promise<VehicleServiceRecordDto[] | DocumentPageDto<VehicleServiceRecordDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59), the user's branches in SQL. Without: the plain list.
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.pageRecords(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.listRecords(db, query);
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<VehicleServiceRecordDto> {
    return this.service.getRecord(this.connections.getClient(schema), id);
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createVehicleServiceRecordSchema)) body: CreateVehicleServiceRecordDto,
  ): Promise<VehicleServiceRecordDto> {
    return this.service.createRecord(this.connections.getClient(schema), body, { schema, userId: user.sub });
  }

  @Post(':id/void')
  void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(voidVehicleServiceRecordSchema)) body: VoidVehicleServiceRecordDto,
  ): Promise<VehicleServiceRecordDto> {
    return this.service.voidRecord(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }
}
