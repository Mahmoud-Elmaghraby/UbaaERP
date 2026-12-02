import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  createVehicleDocumentSchema,
  renewVehicleDocumentSchema,
  updateVehicleDocumentSchema,
  vehicleDocumentQuerySchema,
  voidFleetCostSchema,
  type CreateVehicleDocumentDto,
  type RenewVehicleDocumentDto,
  type UpdateVehicleDocumentDto,
  type VehicleDocumentDto,
  type VehicleDocumentQueryDto,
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
import { VehicleDocumentsService } from '../application/vehicle-documents.service';

/** Renewals (migration 0160): licences, insurance, inspections, drivers' licences. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.FLEET)
@RequirePermissions(F.manage)
@AuditChanges('fleet', 'vehicle_document', { table: 'vehicle_documents' })
@Controller('vehicle-documents')
export class VehicleDocumentsController {
  constructor(
    private readonly service: VehicleDocumentsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...ANY_FLEET_PERMISSION)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(vehicleDocumentQuerySchema)) query: VehicleDocumentQueryDto,
  ): Promise<VehicleDocumentDto[] | DocumentPageDto<VehicleDocumentDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59). Without: the plain list (alerts, a vehicle's renewals).
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.list(db, query);
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createVehicleDocumentSchema)) body: CreateVehicleDocumentDto,
  ): Promise<VehicleDocumentDto> {
    return this.service.create(this.connections.getClient(schema), body, { schema, userId: user.sub });
  }

  @Patch(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateVehicleDocumentSchema)) body: UpdateVehicleDocumentDto,
  ): Promise<VehicleDocumentDto> {
    return this.service.update(this.connections.getClient(schema), id, body);
  }

  @Post(':id/renew')
  renew(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(renewVehicleDocumentSchema)) body: RenewVehicleDocumentDto,
  ): Promise<VehicleDocumentDto> {
    return this.service.renew(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  /** Migration 0161: undoes a renewal's payment (mirror entry); the row stays. */
  @Post(':id/void-payment')
  voidPayment(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(voidFleetCostSchema)) body: VoidFleetCostDto,
  ): Promise<VehicleDocumentDto> {
    return this.service.voidPayment(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.service.delete(this.connections.getClient(schema), id);
  }
}
