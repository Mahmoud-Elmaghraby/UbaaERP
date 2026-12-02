import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  cancelTripSchema,
  createVehicleTripSchema,
  markTripDeliverySchema,
  tripDeliveriesSchema,
  tripDeliveryCandidateQuerySchema,
  tripOutSchema,
  tripReturnSchema,
  updateVehicleTripSchema,
  vehicleTripQuerySchema,
  type CancelTripDto,
  type CreateVehicleTripDto,
  type MarkTripDeliveryDto,
  type TripDeliveriesDto,
  type TripDeliveryCandidateDto,
  type TripDeliveryCandidateQueryDto,
  type TripOutDto,
  type TripReturnDto,
  type UpdateVehicleTripDto,
  type VehicleTripDto,
  type VehicleTripQueryDto,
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
import { VehicleTripsService, type TripActor } from '../application/vehicle-trips.service';

/** Seeing every trip: the fleet's managers and viewers; a driver alone sees his own. */
function readActor(schema: string, user: JwtAccessPayload): TripActor {
  const all = [F.view, F.manage, F.tripsManage].some((key) => user.permissions.includes(key));
  return { schema, userId: user.sub, ownTripsOnly: !all };
}

/** Taking out, marking, bringing back: any trip with fleet.trips.manage, else (fleet.trips.drive) one's own. */
function driveActor(schema: string, user: JwtAccessPayload): TripActor {
  return { schema, userId: user.sub, ownTripsOnly: !user.permissions.includes(F.tripsManage) };
}

/**
 * Vehicle trips (TR-, migration 0163). Reading: any fleet key (a driver alone: his own trips); planning, editing,
 * cancelling and loading delivery notes: fleet.trips.manage; out / marks / back: fleet.trips.manage or .drive.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.tripsManage)
@AuditChanges('fleet', 'vehicle_trip', { table: 'vehicle_trips' })
@Controller('vehicle-trips')
export class VehicleTripsController {
  constructor(
    private readonly service: VehicleTripsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(vehicleTripQuerySchema)) query: VehicleTripQueryDto,
  ): Promise<VehicleTripDto[] | DocumentPageDto<VehicleTripDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59), the user's branches in SQL. Without: the plain list.
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, query, readActor(schema, user), await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.list(db, query, readActor(schema, user));
  }

  /** Confirmed delivery notes of the vehicle's branch that no live trip holds. */
  @Get('delivery-candidates')
  candidates(
    @CurrentTenantSchema() schema: string,
    @Query(new ZodValidationPipe(tripDeliveryCandidateQuerySchema)) query: TripDeliveryCandidateQueryDto,
  ): Promise<TripDeliveryCandidateDto[]> {
    return this.service.candidates(this.connections.getClient(schema), query);
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id', new ParseUUIDPipe()) id: string): Promise<VehicleTripDto> {
    return this.service.get(this.connections.getClient(schema), id, readActor(schema, user));
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createVehicleTripSchema)) body: CreateVehicleTripDto,
  ): Promise<VehicleTripDto> {
    return this.service.create(this.connections.getClient(schema), body, driveActor(schema, user));
  }

  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateVehicleTripSchema)) body: UpdateVehicleTripDto,
  ): Promise<VehicleTripDto> {
    return this.service.update(this.connections.getClient(schema), id, body);
  }

  @Post(':id/cancel')
  cancel(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(cancelTripSchema)) body: CancelTripDto,
  ): Promise<VehicleTripDto> {
    return this.service.cancel(this.connections.getClient(schema), id, body.reason);
  }

  @Post(':id/deliveries')
  addDeliveries(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(tripDeliveriesSchema)) body: TripDeliveriesDto,
  ): Promise<VehicleTripDto> {
    return this.service.addDeliveries(this.connections.getClient(schema), id, body.deliveryIds, driveActor(schema, user));
  }

  @Delete(':id/deliveries/:deliveryId')
  removeDelivery(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
  ): Promise<VehicleTripDto> {
    return this.service.removeDelivery(this.connections.getClient(schema), id, deliveryId);
  }

  @Post(':id/out')
  @RequirePermissions()
  @RequireAnyPermission(F.tripsManage, F.tripsDrive)
  takeOut(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(tripOutSchema)) body: TripOutDto,
  ): Promise<VehicleTripDto> {
    return this.service.takeOut(this.connections.getClient(schema), id, body, driveActor(schema, user));
  }

  @Post(':id/deliveries/:deliveryId/mark')
  @RequirePermissions()
  @RequireAnyPermission(F.tripsManage, F.tripsDrive)
  mark(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Body(new ZodValidationPipe(markTripDeliverySchema)) body: MarkTripDeliveryDto,
  ): Promise<VehicleTripDto> {
    return this.service.markDelivery(this.connections.getClient(schema), id, deliveryId, body, driveActor(schema, user));
  }

  @Post(':id/return')
  @RequirePermissions()
  @RequireAnyPermission(F.tripsManage, F.tripsDrive)
  bringBack(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(tripReturnSchema)) body: TripReturnDto,
  ): Promise<VehicleTripDto> {
    return this.service.bringBack(this.connections.getClient(schema), id, body, driveActor(schema, user));
  }
}
