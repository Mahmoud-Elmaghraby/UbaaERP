import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  createRentContractSchema,
  postRentChargesSchema,
  rentChargeQuerySchema,
  rentContractChangeSchema,
  rentContractQuerySchema,
  updateRentChargeSchema,
  updateRentContractSchema,
  vehicleCostReportQuerySchema,
  voidFleetCostSchema,
  type CreateRentContractDto,
  type GenerateRentChargesResultDto,
  type PostRentChargesDto,
  type RentChargeDto,
  type RentChargeQueryDto,
  type RentContractChangeDto,
  type RentContractDto,
  type RentContractQueryDto,
  type UpdateRentChargeDto,
  type UpdateRentContractDto,
  type VehicleCostReportDto,
  type VehicleCostReportQueryDto,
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
import { VehicleRentService } from '../application/vehicle-rent.service';
import { VehicleCostReportService } from '../application/vehicle-cost-report.service';

const GUARDS = [JwtAuthGuard, PermissionsGuard, PlanFeatureGuard] as const;
const skipSchema = z.object({ notes: z.string().trim().max(500).nullable().optional() });

/** Rent contracts of rented vehicles (VR-, migration 0162). Reading: any fleet key; writing: fleet.manage. */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.manage)
@AuditChanges('fleet', 'vehicle_rent_contract', { table: 'vehicle_rent_contracts' })
@Controller('vehicle-rent-contracts')
export class VehicleRentContractsController {
  constructor(
    private readonly service: VehicleRentService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(rentContractQuerySchema)) query: RentContractQueryDto,
  ): Promise<RentContractDto[] | DocumentPageDto<RentContractDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59), the user's branches in SQL. Without: the plain list (a vehicle's contracts).
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.pageContracts(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.listContracts(db, query);
  }

  /** Makes the months due up to today for every contract now (the schedule does it hourly too). */
  @Post('generate')
  @RequirePermissions()
  @RequireAnyPermission(F.manage, F.servicesManage)
  generate(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload): Promise<GenerateRentChargesResultDto> {
    return this.service.generateDue(this.connections.getClient(schema), { schema, userId: user.sub });
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<RentContractDto> {
    return this.service.getContract(this.connections.getClient(schema), id);
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createRentContractSchema)) body: CreateRentContractDto,
  ): Promise<RentContractDto> {
    return this.service.createContract(this.connections.getClient(schema), body, { schema, userId: user.sub });
  }

  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateRentContractSchema)) body: UpdateRentContractDto,
  ): Promise<RentContractDto> {
    return this.service.updateContract(this.connections.getClient(schema), id, body);
  }

  /** Amount from a date, pause, resume, the vehicle's return, auto-post on / off. */
  @Post(':id/changes')
  change(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(rentContractChangeSchema)) body: RentContractChangeDto,
  ): Promise<RentContractDto> {
    return this.service.change(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }
}

/** The months of rent (RT-). Reading: any fleet key; editing a draft, posting, skipping, voiding: fleet.services.manage. */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.servicesManage)
@AuditChanges('fleet', 'vehicle_rent_charge', { table: 'vehicle_rent_charges' })
@Controller('vehicle-rent-charges')
export class VehicleRentChargesController {
  constructor(
    private readonly service: VehicleRentService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(rentChargeQuerySchema)) query: RentChargeQueryDto,
  ): Promise<RentChargeDto[] | DocumentPageDto<RentChargeDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59), the user's branches in SQL. Without: the plain list.
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.pageCharges(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.listCharges(db, query);
  }

  @Post('post')
  post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(postRentChargesSchema)) body: PostRentChargesDto,
  ): Promise<RentChargeDto[]> {
    return this.service.postCharges(this.connections.getClient(schema), body.ids, { schema, userId: user.sub });
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  get(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<RentChargeDto> {
    return this.service.getCharge(this.connections.getClient(schema), id);
  }

  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateRentChargeSchema)) body: UpdateRentChargeDto,
  ): Promise<RentChargeDto> {
    return this.service.updateCharge(this.connections.getClient(schema), id, body);
  }

  @Post(':id/skip')
  skip(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(skipSchema)) body: { notes?: string | null },
  ): Promise<RentChargeDto> {
    return this.service.skipCharge(this.connections.getClient(schema), id, body.notes ?? null);
  }

  @Post(':id/void')
  void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(voidFleetCostSchema)) body: VoidFleetCostDto,
  ): Promise<RentChargeDto> {
    return this.service.voidCharge(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  /** W8: makes a voided or skipped month again, as a new draft naming the one it replaces. */
  @Post(':id/redo')
  redo(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<RentChargeDto> {
    return this.service.redoCharge(this.connections.getClient(schema), id);
  }
}

/** Cost per vehicle and per km (migration 0162): the ledger by each vehicle's cost centre. Any fleet key. */
@UseGuards(...GUARDS)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequireAnyPermission(...ANY_FLEET_PERMISSION)
@Controller('fleet-cost-report')
export class FleetCostReportController {
  constructor(
    private readonly service: VehicleCostReportService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  report(@CurrentTenantSchema() schema: string, @Query(new ZodValidationPipe(vehicleCostReportQuerySchema)) query: VehicleCostReportQueryDto): Promise<VehicleCostReportDto> {
    return this.service.report(this.connections.getClient(schema), schema, query);
  }
}
