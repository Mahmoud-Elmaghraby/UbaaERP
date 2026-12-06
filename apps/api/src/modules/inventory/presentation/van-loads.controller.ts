import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { Kysely } from 'kysely';
import {
  createVanLoadSchema,
  receiveStockTransferSchema,
  repVanSchema,
  stockTransferQuerySchema,
  stockTransferSchema,
  updateVanLoadSchema,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
  type StockTransferQueryDto,
  type CreateVanLoadDto,
  type ReceiveStockTransferDto,
  type RepVanDto,
  type VanStockLevelDto,
  type StockTransferDto,
  type StockTransferWithLinesDto,
  type UpdateVanLoadDto,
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
import { INVENTORY_PERMISSIONS as P, canViewCosts } from '../../../shared/auth/inventory-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { formatArMessage } from '../../../shared/errors/error-messages.ar';
import { vanByWarehouse, vanOfUser, type RepVan } from '../../../shared/vans/rep-vans';
import { DAMAGED_LOCATION_CODE } from '../../../shared/catalog/stock-locations';
import { StockTransfersService } from '../application/services/stock-transfers.service';
import { VanSettlementsService } from '../application/services/van-settlements.service';
import { StockMovementsService } from '../application/services/stock-movements.service';
import { InventoryEventPublisher } from '../infrastructure/events/inventory-event-publisher';
import { withLinesToDto } from './stock-transfers.controller';
import { stockLevelToDto } from './stock.controller';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';

const STAFF = [P.transfersManage, P.transfersApprove] as const;

/**
 * The rep's van (migration 0158). A load request is a draft stock transfer into the van:
 *  - the rep (inventory.van.use, linked to a sales rep holding a van) requests, edits or drops it, and
 *    confirms receipt once the storekeeper dispatched it — always for his own van only;
 *  - the storekeeper sees every van's requests here and edits / dispatches them through /stock-transfers
 *    (transfers.manage / transfers.approve), the existing transfer cycle.
 * Without the storekeeper's keys the user only ever reaches his own van; a rep without a van gets 403.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.SALES_VANS)
@RequirePermissions()
@RequireAnyPermission(P.vanUse, ...STAFF)
@AuditedByEvents('create / receive publish inventory.stock_transfer events; edits have @AuditAction')
@Controller('van-loads')
export class VanLoadsController {
  constructor(
    private readonly transfers: StockTransfersService,
    private readonly stock: StockMovementsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: InventoryEventPublisher,
    private readonly settlements: VanSettlementsService,
  ) {}

  /** The user's own van (null when the user is no rep or the rep has no van). */
  @Get('my-van')
  async myVan(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload): Promise<RepVanDto | null> {
    const van = await vanOfUser(this.connections.getClient(schema), user.sub);
    return van ? repVanSchema.parse(van) : null;
  }

  /**
   * What is on the user's own van, per location and lot level (staff: GET /stock/levels?warehouseId=). Rows of the
   * van's damaged / expired location (returns taken back from shops) say `damaged` and come last: they are on the van
   * but are not for sale — before, they came mixed with the sellable rows (W6).
   */
  @Get('my-van/stock')
  async myVanStock(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload): Promise<VanStockLevelDto[]> {
    const db = this.connections.getClient(schema);
    const van = await this.ownVan(db, user);
    const [levels, damagedLocations] = await Promise.all([
      this.stock.listStockLevels(db, { warehouseId: van.warehouseId }),
      db
        .selectFrom('warehouse_locations')
        .select('id')
        .where('warehouse_id', '=', van.warehouseId)
        .where('code', '=', DAMAGED_LOCATION_CODE)
        .execute(),
    ]);
    const damaged = new Set(damagedLocations.map((location) => location.id));
    const showCost = canViewCosts(user.permissions);
    return levels
      .filter((level) => level.quantityOnHand !== 0)
      .map((level) => ({ ...stockLevelToDto(level, showCost), damaged: damaged.has(level.locationId) }))
      .sort((a, b) => Number(a.damaged) - Number(b.damaged));
  }

  /** Staff: every van's loads (or one van's). A rep: his own van's. */
  @Get()
  /** With `limit`: one page (gap #59) — status tab, van, source warehouse, date, branch, search; the rep rule in SQL. */
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(stockTransferQuerySchema)) query: StockTransferQueryDto,
  ): Promise<StockTransferDto[] | DocumentPageDto<StockTransferDto>> {
    const db = this.connections.getClient(schema);
    const toWarehouseId = isStaff(user) ? query.vanWarehouseId : (await this.ownVan(db, user)).warehouseId;
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.transfers.page(
        db,
        documentFiltersOf(query),
        { toWarehouseId, toVansOnly: true, fromWarehouseId: query.fromWarehouseId },
        await listScopeOf(db, user),
        paging,
      );
      return toDocumentPageDto(page, page.rows.map((row) => stockTransferSchema.parse(row)), paging);
    }
    const rows = await this.transfers.list(db, { status: query.status, toWarehouseId, toVansOnly: true });
    return rows.map((row) => stockTransferSchema.parse(row));
  }

  @Get(':id')
  async get(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id') id: string): Promise<StockTransferWithLinesDto> {
    const db = this.connections.getClient(schema);
    const load = await this.loadFor(db, user, id);
    return withLinesToDto(load, canViewCosts(user.permissions));
  }

  @Post()
  @CheckDocumentDates('transferDate')
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createVanLoadSchema)) body: CreateVanLoadDto,
  ): Promise<StockTransferWithLinesDto> {
    const db = this.connections.getClient(schema);
    let van: RepVan;
    if (isStaff(user) && body.vanWarehouseId) {
      const found = await vanByWarehouse(db, body.vanWarehouseId);
      if (!found) throw notAVan();
      van = found;
    } else {
      van = await this.ownVan(db, user);
    }
    if (!van.isActive) {
      throw new BusinessRuleError(`Van "${van.warehouseName}" is inactive.`, {
        code: 'STOCK_TRANSFER.WAREHOUSE_INACTIVE',
        params: { name: van.warehouseName },
      });
    }
    // «Unload every day» (migration 0159): yesterday's settlement first.
    await this.settlements.assertPreviousDaySettled(db, van);
    const fromWarehouseId = body.fromWarehouseId ?? van.loadFromWarehouseId;
    if (!fromWarehouseId) {
      throw new BusinessRuleError(`Van "${van.warehouseName}" has no warehouse to load from.`, {
        code: 'VAN_LOAD.NO_SOURCE',
        params: { name: van.warehouseName },
      });
    }
    await assertNotVan(db, fromWarehouseId);
    const load = await this.transfers.create(
      db,
      {
        fromWarehouseId,
        toWarehouseId: van.warehouseId,
        transferDate: body.transferDate ?? null,
        notes: body.notes ?? null,
        lines: body.lines,
      },
      user.sub,
    );
    this.events.publish('stock_transfer', 'created', { schema, entityId: load.id, actorUserId: user.sub });
    return withLinesToDto(load, canViewCosts(user.permissions));
  }

  /** A draft request: the rep changes the items, the date or the source; the van stays his. */
  @AuditAction('inventory', 'stock_transfer', { table: 'stock_transfers' })
  @Patch(':id')
  @CheckDocumentDates('transferDate')
  async update(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateVanLoadSchema)) body: UpdateVanLoadDto,
  ): Promise<StockTransferWithLinesDto> {
    const db = this.connections.getClient(schema);
    const load = await this.loadFor(db, user, id);
    if (body.fromWarehouseId) await assertNotVan(db, body.fromWarehouseId);
    const updated = await this.transfers.update(db, load.id, {
      ...(body.fromWarehouseId ? { fromWarehouseId: body.fromWarehouseId } : {}),
      ...(body.transferDate ? { transferDate: body.transferDate } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      ...(body.lines ? { lines: body.lines } : {}),
    });
    return withLinesToDto(updated, canViewCosts(user.permissions));
  }

  @AuditAction('inventory', 'stock_transfer', { table: 'stock_transfers' })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id') id: string): Promise<void> {
    const db = this.connections.getClient(schema);
    const load = await this.loadFor(db, user, id);
    await this.transfers.delete(db, load.id);
  }

  /**
   * The rep confirms what reached his van (lines left out arrive in full; a short line's missing value is
   * written off, as on any transfer). Staff may confirm too, with transfers.approve.
   */
  @Post(':id/receive')
  async receive(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(receiveStockTransferSchema)) body: ReceiveStockTransferDto,
  ): Promise<StockTransferWithLinesDto> {
    const db = this.connections.getClient(schema);
    const load = await this.loadFor(db, user, id);
    if (!user.permissions.includes(P.transfersApprove) && !(await this.isOwnVan(db, user, load.toWarehouseId))) {
      throw new ForbiddenException(`Missing required permission(s): ${P.transfersApprove}.`);
    }
    const received = await this.transfers.receive(db, load.id, body, { schema, userId: user.sub });
    this.events.publish('stock_transfer', 'received', { schema, entityId: load.id, actorUserId: user.sub });
    return withLinesToDto(received, canViewCosts(user.permissions));
  }

  /** The transfer, if it is a load into a van this user may handle. */
  private async loadFor(db: Kysely<TenantDatabase>, user: JwtAccessPayload, id: string) {
    const load = await this.transfers.getById(db, id);
    const van = await vanByWarehouse(db, load.toWarehouseId);
    if (!van) throw entityNotFound('STOCK_TRANSFER', id);
    if (!isStaff(user) && !(await this.isOwnVan(db, user, van.warehouseId))) throw entityNotFound('STOCK_TRANSFER', id);
    return load;
  }

  private async isOwnVan(db: Kysely<TenantDatabase>, user: JwtAccessPayload, warehouseId: string): Promise<boolean> {
    if (!user.permissions.includes(P.vanUse)) return false;
    return (await vanOfUser(db, user.sub))?.warehouseId === warehouseId;
  }

  private async ownVan(db: Kysely<TenantDatabase>, user: JwtAccessPayload): Promise<RepVan> {
    const van = user.permissions.includes(P.vanUse) ? await vanOfUser(db, user.sub) : null;
    if (!van) {
      throw new ForbiddenException({ statusCode: 403, code: 'VAN_LOAD.NO_VAN', message: formatArMessage('VAN_LOAD.NO_VAN') });
    }
    return van;
  }
}

function isStaff(user: JwtAccessPayload): boolean {
  return STAFF.some((key) => user.permissions.includes(key));
}

function notAVan(): BusinessRuleError {
  return new BusinessRuleError('The warehouse is not a rep\'s van.', { code: 'VAN_LOAD.NOT_A_VAN' });
}

/** Loads come from a plain warehouse (a van is never a source here; van to van moves are plain transfers). */
async function assertNotVan(db: Kysely<TenantDatabase>, warehouseId: string): Promise<void> {
  const source = await db.selectFrom('warehouses').select(['name', 'kind']).where('id', '=', warehouseId).executeTakeFirst();
  if (!source) throw entityNotFound('WAREHOUSE', warehouseId);
  if (source.kind === 'van') {
    throw new BusinessRuleError(`Warehouse "${source.name}" can't supply a van.`, {
      code: 'WAREHOUSE.LOAD_FROM_INVALID',
      params: { name: source.name },
    });
  }
}
