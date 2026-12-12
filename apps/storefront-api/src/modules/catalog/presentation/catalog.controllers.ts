import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  sfItemOverrideSchema,
  sfQuoteRequestSchema,
  type SfItemOverrideInput,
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

/** `/app/v1`: the catalogue with the customer's own prices, and a cart quote (plan §5). */
@Controller('app/v1')
@UseGuards(CustomerAuthGuard)
export class AppCatalogController {
  constructor(private readonly catalog: CatalogReadService) {}

  @Get('catalog')
  get(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.catalog.catalog(tenant, customer);
  }

  @Post('orders/quote')
  @HttpCode(200)
  quote(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer, @Body(new ZodValidationPipe(sfQuoteRequestSchema)) body: SfQuoteRequest) {
    return this.catalog.quote(tenant, customer, body);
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
