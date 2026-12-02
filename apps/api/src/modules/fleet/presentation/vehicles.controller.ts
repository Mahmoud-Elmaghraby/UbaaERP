import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  assignVehicleDriverSchema,
  createVehicleOdometerReadingSchema,
  createVehicleSchema,
  createVehicleServicePlanSchema,
  updateVehicleSchema,
  vehicleListQuerySchema,
  vehicleOdometerQuerySchema,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
  type VehicleOdometerQueryDto,
  type AssignVehicleDriverDto,
  type CreateVehicleDto,
  type CreateVehicleOdometerReadingDto,
  type CreateVehicleServicePlanDto,
  type FleetAlertDto,
  type FleetOptionsDto,
  type UpdateVehicleDto,
  type VehicleDriverDto,
  type VehicleDto,
  type VehicleListQueryDto,
  type VehicleOdometerReadingDto,
  type VehicleServicePlanDto,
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
import { AuditChanges, AuditEntity } from '../../../shared/audit/audit-changes.interceptor';
import { localIsoDate } from '../../../shared/time/local-date';
import { VehiclesService } from '../application/vehicles.service';
import { VehicleMaintenanceService } from '../application/vehicle-maintenance.service';
import { FleetAlertsService } from '../application/fleet-alerts.service';

/**
 * The vehicle file (migration 0160): vehicles, their drivers, odometer log and maintenance plans, and the fleet's
 * alerts. Behind the 'fleet' switch. Reading needs any fleet key; the file needs fleet.manage; odometer readings
 * fleet.services.manage (whoever records maintenance).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.manage)
@AuditChanges('fleet', 'vehicle', { table: 'vehicles' })
@Controller('vehicles')
export class VehiclesController {
  constructor(
    private readonly service: VehiclesService,
    private readonly maintenance: VehicleMaintenanceService,
    private readonly alerts: FleetAlertsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  list(@CurrentTenantSchema() schema: string, @Query(new ZodValidationPipe(vehicleListQuerySchema)) query: VehicleListQueryDto): Promise<VehicleDto[]> {
    return this.service.list(this.connections.getClient(schema), query);
  }

  /** Drivers, van warehouses and fixed assets the form offers. */
  @Get('options')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  options(@CurrentTenantSchema() schema: string): Promise<FleetOptionsDto> {
    return this.service.options(this.connections.getClient(schema));
  }

  /** Every open alert of the fleet: expired / due renewals and overdue / due maintenance. */
  @Get('alerts')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  allAlerts(@CurrentTenantSchema() schema: string): Promise<FleetAlertDto[]> {
    return this.alerts.alerts(this.connections.getClient(schema), localIsoDate());
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<VehicleDto> {
    return this.service.getById(this.connections.getClient(schema), id);
  }

  @Get(':id/alerts')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  vehicleAlerts(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<FleetAlertDto[]> {
    return this.alerts.alerts(this.connections.getClient(schema), localIsoDate(), id);
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createVehicleSchema)) body: CreateVehicleDto,
  ): Promise<VehicleDto> {
    return this.service.create(this.connections.getClient(schema), body, user.sub);
  }

  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateVehicleSchema)) body: UpdateVehicleDto,
  ): Promise<VehicleDto> {
    return this.service.update(this.connections.getClient(schema), id, body);
  }

  // ── drivers ──

  @Get(':id/drivers')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  drivers(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<VehicleDriverDto[]> {
    return this.service.drivers(this.connections.getClient(schema), id);
  }

  @Post(':id/drivers')
  @AuditEntity('vehicle_driver', { action: 'driver_assigned' })
  assignDriver(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(assignVehicleDriverSchema)) body: AssignVehicleDriverDto,
  ): Promise<VehicleDriverDto[]> {
    return this.service.assignDriver(this.connections.getClient(schema), id, body, user.sub);
  }

  // ── odometer ──

  @Get(':id/odometer')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async odometer(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodValidationPipe(vehicleOdometerQuerySchema)) query: VehicleOdometerQueryDto,
  ): Promise<VehicleOdometerReadingDto[] | DocumentPageDto<VehicleOdometerReadingDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59). Without: the whole log.
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.odometerPage(db, id, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.odometerLog(db, id);
  }

  @Post(':id/odometer')
  @RequirePermissions(F.servicesManage)
  @AuditEntity('vehicle_odometer_reading', { action: 'odometer_recorded' })
  addReading(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(createVehicleOdometerReadingSchema)) body: CreateVehicleOdometerReadingDto,
  ): Promise<VehicleOdometerReadingDto[]> {
    return this.service.addReading(this.connections.getClient(schema), id, body, user.sub);
  }

  @Delete(':id/odometer/:readingId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(F.servicesManage)
  @AuditEntity('vehicle_odometer_reading', { table: 'vehicle_odometer_readings', idParam: 'readingId' })
  async deleteReading(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('readingId', new ParseUUIDPipe()) readingId: string,
  ): Promise<void> {
    await this.service.deleteReading(this.connections.getClient(schema), id, readingId);
  }

  // ── maintenance plans ──

  @Get(':id/plans')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  plans(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<VehicleServicePlanDto[]> {
    return this.maintenance.listPlans(this.connections.getClient(schema), id);
  }

  @Post(':id/plans')
  @AuditEntity('vehicle_service_plan', { action: 'plan_added' })
  addPlan(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(createVehicleServicePlanSchema)) body: CreateVehicleServicePlanDto,
  ): Promise<VehicleServicePlanDto> {
    return this.maintenance.createPlan(this.connections.getClient(schema), id, body);
  }
}
