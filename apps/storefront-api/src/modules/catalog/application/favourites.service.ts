import { Injectable } from '@nestjs/common';
import type { SfFavouritesDto } from '@erp-platform/contracts';
import type { AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import { AppError } from '../../../shared/errors/app-error';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';

/**
 * The customer's favourites (tier A5), kept on the server so every phone they sign in on shows the same list. Adding
 * twice or removing what is not there is a no-op. Every query is keyed by the token's own customer id.
 */
@Injectable()
export class FavouritesService {
  /** Enough for a shop's regular range; stops a runaway client from growing the table without bound. */
  static readonly MAX = 500;

  constructor(private readonly connections: StorefrontConnectionManager) {}

  async list(tenant: ResolvedTenant, customer: AuthenticatedCustomer): Promise<SfFavouritesDto> {
    const db = this.connections.getClient(tenant.schemaName);
    const rows = await db
      .selectFrom('customer_favourites')
      .select('variant_id')
      .where('customer_id', '=', customer.id)
      .orderBy('created_at', 'desc')
      .orderBy('variant_id')
      .execute();
    return { variantIds: rows.map((r) => r.variant_id) };
  }

  async add(tenant: ResolvedTenant, customer: AuthenticatedCustomer, variantId: string): Promise<void> {
    const db = this.connections.getClient(tenant.schemaName);
    const variant = await db.selectFrom('catalog_variants').select('id').where('id', '=', variantId).where('active', '=', true).executeTakeFirst();
    if (!variant) throw new AppError(404, 'item_not_found');
    const { count } = await db
      .selectFrom('customer_favourites')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('customer_id', '=', customer.id)
      .executeTakeFirstOrThrow();
    if (Number(count) >= FavouritesService.MAX) throw new AppError(409, 'favourites_full', { max: FavouritesService.MAX });
    await db
      .insertInto('customer_favourites')
      .values({ customer_id: customer.id, variant_id: variantId })
      .onConflict((oc) => oc.columns(['customer_id', 'variant_id']).doNothing())
      .execute();
  }

  async remove(tenant: ResolvedTenant, customer: AuthenticatedCustomer, variantId: string): Promise<void> {
    const db = this.connections.getClient(tenant.schemaName);
    await db.deleteFrom('customer_favourites').where('customer_id', '=', customer.id).where('variant_id', '=', variantId).execute();
  }
}
