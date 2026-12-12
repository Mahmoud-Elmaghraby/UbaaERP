import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  sfCatalogPageQuerySchema,
  sfItemOverrideSchema,
  sfQuoteRequestSchema,
  type SfCatalogPageQuery,
  type SfItemOverrideInput,
  type SfPanelItemDto,
  type SfQuoteRequest,
  type SfSourceCustomerDto,
} from '@erp-platform/contracts';
import { sql } from 'kysely';
import { CustomerAuthGuard, StaffAuthGuard } from '../../../shared/auth/auth.guards';
import { AppError } from '../../../shared/errors/app-error';
import { CurrentCustomer, CurrentTenant, type AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { ConnectorRegistry } from '../../connectors/connector-registry';
import { CatalogReadService } from '../application/catalog-read.service';
import { CatalogSyncService } from '../application/catalog-sync.service';
import { FavouritesService } from '../application/favourites.service';

/** `/app/v1`: the catalogue with the customer's own prices (whole, or a page at a time), and a cart quote (plan §5). */
@Controller('app/v1')
@UseGuards(CustomerAuthGuard)
export class AppCatalogController {
  constructor(private readonly catalog: CatalogReadService) {}

  @Get('catalog')
  get(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.catalog.catalog(tenant, customer);
  }

  /** One page of the catalogue: `?q=&categoryId=&favourites=true&cursor=&limit=`. */
  @Get('catalog/items')
  items(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Query(new ZodValidationPipe(sfCatalogPageQuerySchema)) query: SfCatalogPageQuery) {
    return this.catalog.page(tenant, customer, query);
  }

  @Get('catalog/categories')
  categories(@CurrentTenant() tenant: ResolvedTenant) {
    return this.catalog.categories(tenant);
  }

  @Post('orders/quote')
  @HttpCode(200)
  quote(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Body(new ZodValidationPipe(sfQuoteRequestSchema)) body: SfQuoteRequest) {
    return this.catalog.quote(tenant, customer, body);
  }
}

/** `/app/v1/favourites`: the customer's favourite items, kept on the server (tier A5). */
@Controller('app/v1/favourites')
@UseGuards(CustomerAuthGuard)
export class AppFavouritesController {
  constructor(private readonly favourites: FavouritesService) {}

  @Get()
  list(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.favourites.list(tenant, customer);
  }

  @Put(':variantId')
  @HttpCode(204)
  async add(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Param('variantId', new ParseUUIDPipe()) variantId: string): Promise<void> {
    await this.favourites.add(tenant, customer, variantId);
  }

  @Delete(':variantId')
  @HttpCode(204)
  async remove(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Param('variantId', new ParseUUIDPipe()) variantId: string): Promise<void> {
    await this.favourites.remove(tenant, customer, variantId);
  }
}

/** `/panel/v1`: sync status and "sync now", item overrides, branches and source customers for the pickers (plan §6). */
@Controller('panel/v1')
@UseGuards(StaffAuthGuard)
export class PanelCatalogController {
  constructor(
    private readonly sync: CatalogSyncService,
    private readonly connections: StorefrontConnectionManager,
    private readonly connectors: ConnectorRegistry,
  ) {}

  @Post('catalog/sync')
  @HttpCode(200)
  async syncNow(@CurrentTenant() tenant: ResolvedTenant) {
    const runs = await this.sync.syncAll(tenant);
    if (runs === 'busy') throw new AppError(409, 'sync_in_progress');
    return runs;
  }

  @Get('catalog/sync-runs')
  runs(@CurrentTenant() tenant: ResolvedTenant) {
    return this.sync.recentRuns(tenant);
  }

  /** Every synced item with the panel's override, for hiding, featuring and photos. Optional name filter. */
  @Get('catalog/items')
  async items(@CurrentTenant() tenant: ResolvedTenant, @Query('q') q?: string): Promise<SfPanelItemDto[]> {
    let query = this.connections
      .getClient(tenant.schemaName)
      .selectFrom('catalog_items as i')
      .leftJoin('item_overrides as o', 'o.item_id', 'i.id')
      .leftJoin('catalog_categories as c', 'c.source_id', 'i.category_source_id')
      .select([
        'i.id',
        'i.name',
        'c.name as categoryName',
        'i.active',
        'i.image_url as sourceImageUrl',
        'i.description as sourceDescription',
        'o.hidden',
        'o.featured',
        'o.sort',
        'o.description',
        'o.image_url as imageUrl',
      ])
      .orderBy('i.name')
      .limit(1000);
    const term = (q ?? '').trim();
    if (term) query = query.where('i.name', 'ilike', `%${term.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`);
    const rows = await query.execute();
    return rows.map((r) => ({ ...r, hidden: r.hidden ?? false, featured: r.featured ?? false, sort: r.sort ?? null, description: r.description ?? null, imageUrl: r.imageUrl ?? null }));
  }

  @Put('catalog/items/:id/override')
  async override(
    @CurrentTenant() tenant: ResolvedTenant,
    @Param('id', new ParseUUIDPipe()) itemId: string,
    @Body(new ZodValidationPipe(sfItemOverrideSchema)) body: SfItemOverrideInput,
  ) {
    const db = this.connections.getClient(tenant.schemaName);
    const item = await db.selectFrom('catalog_items').select('id').where('id', '=', itemId).executeTakeFirst();
    if (!item) throw new AppError(404, 'item_not_found');
    const values = {
      ...(body.hidden !== undefined && { hidden: body.hidden }),
      ...(body.featured !== undefined && { featured: body.featured }),
      ...(body.sort !== undefined && { sort: body.sort }),
      ...(body.description !== undefined && { description: body.description }),
      ...(body.imageUrl !== undefined && { image_url: body.imageUrl }),
    };
    const row = await db
      .insertInto('item_overrides')
      .values({ item_id: itemId, sort: null, description: null, image_url: null, ...values })
      .onConflict((oc) => oc.column('item_id').doUpdateSet({ ...values, updated_at: sql<Date>`now()` }))
      .returningAll()
      .executeTakeFirstOrThrow();
    return { itemId: row.item_id, hidden: row.hidden, featured: row.featured, sort: row.sort, description: row.description, imageUrl: row.image_url };
  }

  @Get('branches')
  async branches(@CurrentTenant() tenant: ResolvedTenant) {
    const rows = await this.connections.getClient(tenant.schemaName).selectFrom('branches').select(['id', 'name', 'active']).orderBy('name').execute();
    return rows;
  }

  /** Searches the source's customers (by name or phone) for the invite and approve pickers. */
  @Get('source-customers')
  async sourceCustomers(@CurrentTenant() tenant: ResolvedTenant, @Query('q') q?: string): Promise<SfSourceCustomerDto[]> {
    const query = (q ?? '').trim();
    if (query.length < 2) throw new AppError(400, 'query_too_short');
    const found = await (await this.connectors.forTenant(tenant)).searchCustomers(query);
    const ids = found.map((c) => c.sourceCustomerId);
    const linked = ids.length
      ? new Set((await this.connections.getClient(tenant.schemaName).selectFrom('customers').select('source_customer_id').where('source_customer_id', 'in', ids).execute()).map((r) => r.source_customer_id))
      : new Set<string | null>();
    return found.slice(0, 50).map((c) => ({ ...c, linked: linked.has(c.sourceCustomerId) }));
  }
}
