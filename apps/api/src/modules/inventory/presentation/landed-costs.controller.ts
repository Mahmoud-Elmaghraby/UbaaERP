import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  landedCostSchema,
  applyLandedCostSchema,
  landedCostQuerySchema,
  landedCostSourceLineSchema,
  voidLandedCostSchema,
  type LandedCostSourceLineDto,
  type VoidLandedCostDto,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
  type LandedCostQueryDto,
  type LandedCostDto,
  type ApplyLandedCostDto,
} from '@erp-platform/contracts';
import type { LandedCost } from '../domain/landed-cost.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { INVENTORY_PERMISSIONS as P } from '../../../shared/auth/inventory-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { LandedCostsService } from '../application/services/landed-costs.service';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { InventoryEventPublisher } from '../infrastructure/events/inventory-event-publisher';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

function landedCostToDto(landedCost: LandedCost): LandedCostDto {
  return landedCostSchema.parse({
    id: landedCost.id,
    totalCost: moneyToDto(landedCost.totalCost),
    allocationMethod: landedCost.allocationMethod,
    referenceType: landedCost.referenceType,
    referenceId: landedCost.referenceId,
    notes: landedCost.notes,
    createdBy: landedCost.createdBy,
    createdAt: landedCost.createdAt,
    allocations: landedCost.allocations.map((allocation) => ({
      id: allocation.id,
      landedCostId: allocation.landedCostId,
      stockMovementId: allocation.stockMovementId,
      productVariantId: allocation.productVariantId,
      locationId: allocation.locationId,
      warehouseId: allocation.warehouseId,
      allocatedAmount: moneyToDto(allocation.allocatedAmount),
      expensedAmount: moneyToDto(allocation.expensedAmount),
      resultingAverageCost: moneyToDto(allocation.resultingAverageCost),
      createdAt: allocation.createdAt,
    })),
    sourcePurchaseInvoiceLineId: landedCost.sourcePurchaseInvoiceLineId,
    sourceInvoice: landedCost.sourceInvoice,
    voided: landedCost.voided,
  });
}

@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequirePermissions(P.landedCostsManage, P.costsView)
@RequireFeature(FEATURE_KEYS.INVENTORY_LANDED_COSTS)
@AuditedByEvents('apply publishes inventory.landed_cost events')
@Controller('landed-costs')
export class LandedCostsController {
  constructor(
    private readonly service: LandedCostsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: InventoryEventPublisher,
  ) {}

  /**
   * With `limit`: one page of the filtered list (gap #59) — allocation-method tabs with counts, date, search by notes
   * / reference, totals of the cost for the whole result. Without: the plain list.
   */
  @Get()
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(landedCostQuerySchema)) query: LandedCostQueryDto,
  ): Promise<LandedCostDto[] | DocumentPageDto<LandedCostDto>> {
    const db = this.connections.getClient(schema);
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, documentFiltersOf(query), await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows.map(landedCostToDto), paging);
    }
    const landedCosts = await this.service.list(db);
    return landedCosts.map(landedCostToDto);
  }

  /** Posted service lines of purchase invoices a cost can come from (migration 0169), optionally one invoice's. */
  @Get('source-lines')
  async sourceLines(
    @CurrentTenantSchema() schema: string,
    @Query('purchaseInvoiceId', new ZodValidationPipe(z.string().uuid().optional())) purchaseInvoiceId?: string,
  ): Promise<LandedCostSourceLineDto[]> {
    const db = this.connections.getClient(schema);
    const lines = await this.service.sourceLines(db, { purchaseInvoiceId });
    return lines.map((line) =>
      landedCostSourceLineSchema.parse({
        purchaseInvoiceLineId: line.purchaseInvoiceLineId,
        purchaseInvoiceId: line.purchaseInvoiceId,
        invoiceNumber: line.invoiceNumber,
        productVariantId: line.productVariantId,
        netAmount: moneyToDto(line.net),
        usedAmount: moneyToDto(line.used),
        remainingAmount: moneyToDto(line.net.subtract(line.used)),
      }),
    );
  }

  /** What the apply screen needs to warn: is the clearing account set (unlinked costs credit it, else 55)? */
  @Get('setup')
  async setup(@CurrentTenantSchema() schema: string): Promise<{ clearingAccountConfigured: boolean }> {
    return { clearingAccountConfigured: await this.service.clearingAccountConfigured(this.connections.getClient(schema)) };
  }

  @Get(':id')
  async getById(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<LandedCostDto> {
    const db = this.connections.getClient(schema);
    const landedCost = await this.service.getById(db, id);
    return landedCostToDto(landedCost);
  }

  @Post()
  async apply(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(applyLandedCostSchema)) body: ApplyLandedCostDto,
  ): Promise<LandedCostDto> {
    const db = this.connections.getClient(schema);
    const landedCost = await this.service.apply(
      db,
      {
        ...body,
        totalCost: moneyFromDto(body.totalCost),
        createdBy: user.sub,
      },
      { schema, actorUserId: user.sub },
    );
    this.events.publish('landed_cost', 'applied', {
      schema,
      entityId: landedCost.id,
      actorUserId: user.sub,
      metadata: { stockMovementIds: body.stockMovementIds, allocationMethod: body.allocationMethod },
    });
    return landedCostToDto(landedCost);
  }

  /** Accounting review A2 (migration 0169): reverse the cost's value. */
  @Post(':id/void')
  async void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(voidLandedCostSchema)) body: VoidLandedCostDto,
  ): Promise<LandedCostDto> {
    const db = this.connections.getClient(schema);
    const landedCost = await this.service.void(db, id, body, { schema, actorUserId: user.sub });
    this.events.publish('landed_cost', 'voided', {
      schema,
      entityId: id,
      actorUserId: user.sub,
      metadata: { reason: body.reason, date: landedCost.voided?.date ?? null },
    });
    return landedCostToDto(landedCost);
  }
}
