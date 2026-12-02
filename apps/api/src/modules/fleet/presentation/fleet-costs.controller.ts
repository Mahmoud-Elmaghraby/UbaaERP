import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  createFleetStationBillSchema,
  createVehicleFuelLogSchema,
  fleetStationBillQuerySchema,
  updateFleetSettingsSchema,
  vehicleFuelLogQuerySchema,
  vehicleFuelSummaryQuerySchema,
  voidFleetCostSchema,
  type CreateFleetStationBillDto,
  type CreateVehicleFuelLogDto,
  type FleetSettingsDto,
  type FleetStationBillDto,
  type FleetStationBillQueryDto,
  type UpdateFleetSettingsDto,
  type VehicleFuelDefaultsDto,
  type VehicleFuelLogDto,
  type VehicleFuelLogQueryDto,
  type VehicleFuelSummaryDto,
  type VehicleFuelSummaryQueryDto,
  type VoidFleetCostDto,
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
import { VehicleFuelService } from '../application/vehicle-fuel.service';
import { StationBillsService } from '../application/station-bills.service';
import { FleetMoneyService } from '../application/fleet-money.service';

const GUARDS = [JwtAuthGuard, PermissionsGuard, PlanFeatureGuard] as const;

/**
 * The fuel log (FL-, migration 0161). Reading needs any fleet key. Recording: fleet.services.manage (any vehicle,
 * any treasury the user may withdraw from), or fleet.fuel.record alone (a driver: the vehicle he drives, his own
 * custody or a station's account). Voiding: fleet.services.manage.
 */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.servicesManage)
@AuditChanges('fleet', 'vehicle_fuel_log', { table: 'vehicle_fuel_logs' })
@Controller('vehicle-fuel-logs')
export class VehicleFuelLogsController {
  constructor(
    private readonly service: VehicleFuelService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(vehicleFuelLogQuerySchema)) query: VehicleFuelLogQueryDto,
  ): Promise<VehicleFuelLogDto[] | DocumentPageDto<VehicleFuelLogDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59), the user's branches in SQL. Without: the plain list (a station bill's fill-ups).
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.list(db, query);
  }

  /** Consumption per vehicle over a period. */
  @Get('summary')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  summary(@CurrentTenantSchema() schema: string, @Query(new ZodValidationPipe(vehicleFuelSummaryQuerySchema)) query: VehicleFuelSummaryQueryDto): Promise<VehicleFuelSummaryDto[]> {
    return this.service.summary(this.connections.getClient(schema), query);
  }

  /** The form's defaults for a vehicle: its current driver and his custody. */
  @Get('defaults/:vehicleId')
  @RequirePermissions()
  @RequireAnyPermission(F.servicesManage, F.fuelRecord)
  defaults(@CurrentTenantSchema() schema: string, @Param('vehicleId', new ParseUUIDPipe()) vehicleId: string): Promise<VehicleFuelDefaultsDto> {
    return this.service.defaults(this.connections.getClient(schema), vehicleId);
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<VehicleFuelLogDto> {
    return this.service.get(this.connections.getClient(schema), id);
  }

  @Post()
  @RequirePermissions()
  @RequireAnyPermission(F.servicesManage, F.fuelRecord)
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createVehicleFuelLogSchema)) body: CreateVehicleFuelLogDto,
  ): Promise<VehicleFuelLogDto> {
    const ownVehicleOnly = !user.permissions.includes(F.servicesManage);
    return this.service.create(this.connections.getClient(schema), body, { schema, userId: user.sub, ownVehicleOnly });
  }

  @Post(':id/void')
  void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(voidFleetCostSchema)) body: VoidFleetCostDto,
  ): Promise<VehicleFuelLogDto> {
    return this.service.void(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }
}

/** The station's bill (SB-, migration 0161). Reading needs any fleet key; posting / voiding fleet.services.manage. */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.servicesManage)
@AuditChanges('fleet', 'fleet_station_bill', { table: 'fleet_station_bills' })
@Controller('fleet-station-bills')
export class FleetStationBillsController {
  constructor(
    private readonly service: StationBillsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(fleetStationBillQuerySchema)) query: FleetStationBillQueryDto,
  ): Promise<FleetStationBillDto[] | DocumentPageDto<FleetStationBillDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59), the user's branches in SQL. Without: the plain list.
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.list(db, query);
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<FleetStationBillDto> {
    return this.service.get(this.connections.getClient(schema), id);
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createFleetStationBillSchema)) body: CreateFleetStationBillDto,
  ): Promise<FleetStationBillDto> {
    return this.service.create(this.connections.getClient(schema), body, { schema, userId: user.sub });
  }

  @Post(':id/void')
  void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(voidFleetCostSchema)) body: VoidFleetCostDto,
  ): Promise<FleetStationBillDto> {
    return this.service.void(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }
}

/** Which treasury expense item fuel, maintenance and licences post to (migration 0161). */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.manage)
@AuditChanges('fleet', 'fleet_settings', { table: 'fleet_settings', singleton: true })
@Controller('fleet-settings')
export class FleetSettingsController {
  constructor(
    private readonly money: FleetMoneyService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string): Promise<FleetSettingsDto> {
    return this.money.settings(this.connections.getClient(schema));
  }

  @Patch()
  update(@CurrentTenantSchema() schema: string, @Body(new ZodValidationPipe(updateFleetSettingsSchema)) body: UpdateFleetSettingsDto): Promise<FleetSettingsDto> {
    return this.money.updateSettings(this.connections.getClient(schema), body);
  }
}
