import { Injectable } from '@nestjs/common';
import type { AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';

/**
 * The phone's push token, kept on the session that phone signed in with (customer_sessions.push_token): signing out
 * or revoking the session stops its notifications at once. A phone can only belong to one session: when another
 * customer signs in on the same phone, the token moves to them, so the first customer's orders never show there.
 */
@Injectable()
export class PushTokensService {
  constructor(private readonly connections: StorefrontConnectionManager) {}

  async set(tenant: ResolvedTenant, customer: AuthenticatedCustomer, token: string | null): Promise<void> {
    const db = this.connections.getClient(tenant.schemaName);
    await db.transaction().execute(async (trx) => {
      if (token) await trx.updateTable('customer_sessions').set({ push_token: null }).where('push_token', '=', token).where('id', '<>', customer.sessionId).execute();
      await trx.updateTable('customer_sessions').set({ push_token: token }).where('id', '=', customer.sessionId).where('customer_id', '=', customer.id).execute();
    });
  }
}
