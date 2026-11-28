import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, UseGuards, type Type } from '@nestjs/common';
import {
  savePriceListSchema,
  type PriceListDto,
  type PriceListKindDto,
  type PriceListSummaryDto,
  type SavePriceListDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PURCHASES_PERMISSIONS as PU, SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { PriceListsService } from '../application/services/price-lists.service';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';

interface PriceListPermissions {
  /** Any of these may read the lists (documents and the POS pick them up). */
  read: string[];
  manage: string;
}

/**
 * One CRUD controller per price-list kind — same endpoints, its own path and permissions:
 * sales lists at /price-lists, supplier lists at /purchase-price-lists. Read by whoever prepares
 * documents in the module; changed with the module's settings permission. No PlanFeatureGuard:
 * master data, like customers and suppliers.
 */
function priceListsController(path: string, permissions: PriceListPermissions, kind: PriceListKindDto): Type<unknown> {
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  // Gap #58: every price change, item by item (product / variant / quantity break) and per-category rule.
  @AuditChanges(kind === 'sale' ? 'sales' : 'purchases', 'price_list', {
    table: 'price_lists',
    children: [
      { table: 'price_list_items', parentKey: 'price_list_id', key: ['product_id', 'product_variant_id', 'min_quantity'], name: 'item' },
      { table: 'price_list_category_rules', parentKey: 'price_list_id', key: ['category_id'], name: 'category_rule' },
    ],
  })
  @Controller(path)
  class PriceListsKindController {
    constructor(
      readonly service: PriceListsService,
      readonly connections: TenantConnectionManager,
    ) {}

    @Get()
    @RequireAnyPermission(...permissions.read)
    list(@CurrentTenantSchema() schema: string): Promise<PriceListSummaryDto[]> {
      return this.service.list(this.connections.getClient(schema), kind);
    }

    @Get(':id')
    @RequireAnyPermission(...permissions.read)
    getById(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<PriceListDto> {
      return this.service.getById(this.connections.getClient(schema), id, kind);
    }

    @Post()
    @RequirePermissions(permissions.manage)
    create(
      @CurrentTenantSchema() schema: string,
      @Body(new ZodValidationPipe(savePriceListSchema)) body: SavePriceListDto,
    ): Promise<PriceListDto> {
      return this.service.save(this.connections.getClient(schema), null, body, kind);
    }

    @Put(':id')
    @RequirePermissions(permissions.manage)
    update(
      @CurrentTenantSchema() schema: string,
      @Param('id') id: string,
      @Body(new ZodValidationPipe(savePriceListSchema)) body: SavePriceListDto,
    ): Promise<PriceListDto> {
      return this.service.save(this.connections.getClient(schema), id, body, kind);
    }

    @Delete(':id')
    @HttpCode(HttpStatus.NO_CONTENT)
    @RequirePermissions(permissions.manage)
    async delete(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
      await this.service.delete(this.connections.getClient(schema), id, kind);
    }
  }
  // Distinct class names keep Nest's logs and route explorer readable.
  Object.defineProperty(PriceListsKindController, 'name', { value: `${kind === 'sale' ? 'Sales' : 'Purchase'}PriceListsController` });
  return PriceListsKindController;
}

export const PriceListsController = priceListsController(
  'price-lists',
  { read: [S.view, S.posUse, S.settingsManage], manage: S.settingsManage },
  'sale',
);
export const PurchasePriceListsController = priceListsController(
  'purchase-price-lists',
  { read: [PU.view, PU.settingsManage], manage: PU.settingsManage },
  'purchase',
);
