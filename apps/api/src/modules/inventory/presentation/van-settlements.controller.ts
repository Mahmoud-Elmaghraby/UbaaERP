import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import type { Kysely } from 'kysely';
import {
  approveVanSettlementSchema,
  createVanSettlementSchema,
  updateVanSettlementCountSchema,
  vanSettlementQuerySchema,
  voidVanSettlementSchema,
  type ApproveVanSettlementDto,
  type CreateVanSettlementDto,
  type UpdateVanSettlementCountDto,
  type VanSettlementDto,
  type VanSettlementQueryDto,
  type VanSettlementReviewDto,
  type VanSettlementSummaryDto,
  type VoidVanSettlementDto,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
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
import { INVENTORY_PERMISSIONS as P } from '../../../shared/auth/inventory-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { formatArMessage } from '../../../shared/errors/error-messages.ar';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { vanByWarehouse, vanOfUser, type RepVan } from '../../../shared/vans/rep-vans';
import { VanSettlementsService } from '../application/services/van-settlements.service';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';

const STAFF = [P.vanSettlementsManage, P.vanSettlementsApprove] as const;

/**
 * The rep's settlement (migration 0159). A rep (inventory.van.use, holding a van) prepares and counts his own
 * van's settlement; a supervisor (inventory.van_settlements.manage) any van's. Approving and voiding need
 * inventory.van_settlements.approve — and a rep never approves his own (checked in the service). Without a
 * staff key the user only ever reaches his own van's settlements.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.SALES_VANS)
@RequirePermissions()
@RequireAnyPermission(P.vanUse, ...STAFF)
@AuditedByEvents('approve / void publish inventory.van_settlement events; the other writes have @AuditAction')
@Controller('van-settlements')
export class VanSettlementsController {
  constructor(
    private readonly service: VanSettlementsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  /**
   * With `limit`: one page of the filtered list (gap #59), the user's branches applied in SQL. Without: the plain
   * list. Either way a rep (no staff key) only ever gets his own van's settlements.
   */
  @Get()
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(vanSettlementQuerySchema)) query: VanSettlementQueryDto,
  ): Promise<VanSettlementSummaryDto[] | DocumentPageDto<VanSettlementSummaryDto>> {
    const db = this.connections.getClient(schema);
    const vanWarehouseId = isStaff(user) ? query.vanWarehouseId : (await ownVan(db, user)).warehouseId;
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, { ...query, vanWarehouseId }, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.list(db, { ...query, vanWarehouseId });
  }

  @Get(':id')
  async get(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id') id: string): Promise<VanSettlementDto> {
    const db = this.connections.getClient(schema);
    await this.assertReach(db, user, id);
    return this.service.get(db, id);
  }

  @Get(':id/review')
  async review(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id') id: string): Promise<VanSettlementReviewDto> {
    const db = this.connections.getClient(schema);
    await this.assertReach(db, user, id);
    return this.service.review(db, id);
  }

  @AuditAction('inventory', 'van_settlement', { action: 'created' })
  @Post()
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createVanSettlementSchema)) body: CreateVanSettlementDto,
  ): Promise<VanSettlementDto> {
    const db = this.connections.getClient(schema);
    let van: RepVan;
    if (user.permissions.includes(P.vanSettlementsManage) && body.vanWarehouseId) {
      const found = await vanByWarehouse(db, body.vanWarehouseId);
      if (!found) throw new BusinessRuleError('The warehouse is not a rep\'s van.', { code: 'VAN_LOAD.NOT_A_VAN' });
      van = found;
    } else {
      van = await ownVan(db, user);
    }
    return this.service.create(db, van, body.notes ?? null, user.sub);
  }

  @AuditAction('inventory', 'van_settlement', { action: 'refreshed' })
  @Post(':id/refresh')
  async refresh(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id') id: string): Promise<VanSettlementDto> {
    const db = this.connections.getClient(schema);
    await this.assertWrite(db, user, id);
    return this.service.refresh(db, id);
  }

  @AuditAction('inventory', 'van_settlement', { table: 'van_settlements' })
  @Patch(':id')
  async updateCount(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateVanSettlementCountSchema)) body: UpdateVanSettlementCountDto,
  ): Promise<VanSettlementDto> {
    const db = this.connections.getClient(schema);
    await this.assertWrite(db, user, id);
    return this.service.updateCount(db, id, body);
  }

  @AuditAction('inventory', 'van_settlement', { action: 'deleted' })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id') id: string): Promise<void> {
    const db = this.connections.getClient(schema);
    await this.assertWrite(db, user, id);
    await this.service.delete(db, id);
  }

  @Post(':id/approve')
  @RequirePermissions(P.vanSettlementsApprove)
  approve(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(approveVanSettlementSchema)) body: ApproveVanSettlementDto,
  ): Promise<VanSettlementDto> {
    return this.service.approve(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  @Post(':id/void')
  @RequirePermissions(P.vanSettlementsApprove)
  void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(voidVanSettlementSchema)) body: VoidVanSettlementDto,
  ): Promise<VanSettlementDto> {
    return this.service.void(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  /** Staff reach every settlement; a rep only his own van's (else it does not exist for him). */
  private async assertReach(db: Kysely<TenantDatabase>, user: JwtAccessPayload, id: string): Promise<void> {
    const vanId = await this.service.vanOf(db, id);
    if (isStaff(user)) return;
    const own = user.permissions.includes(P.vanUse) ? await vanOfUser(db, user.sub) : null;
    if (own?.warehouseId !== vanId) throw entityNotFound('VAN_SETTLEMENT', id);
  }

  /** Counting: the supervisor, or the rep on his own van. */
  private async assertWrite(db: Kysely<TenantDatabase>, user: JwtAccessPayload, id: string): Promise<void> {
    const vanId = await this.service.vanOf(db, id);
    if (user.permissions.includes(P.vanSettlementsManage)) return;
    const own = user.permissions.includes(P.vanUse) ? await vanOfUser(db, user.sub) : null;
    if (own?.warehouseId !== vanId) {
      if (isStaff(user)) throw new ForbiddenException(`Missing required permission(s): ${P.vanSettlementsManage}.`);
      throw entityNotFound('VAN_SETTLEMENT', id);
    }
  }
}

function isStaff(user: JwtAccessPayload): boolean {
  return STAFF.some((key) => user.permissions.includes(key));
}

async function ownVan(db: Kysely<TenantDatabase>, user: JwtAccessPayload): Promise<RepVan> {
  const van = user.permissions.includes(P.vanUse) ? await vanOfUser(db, user.sub) : null;
  if (!van) throw new ForbiddenException({ statusCode: 403, code: 'VAN_LOAD.NO_VAN', message: formatArMessage('VAN_LOAD.NO_VAN') });
  return van;
}
