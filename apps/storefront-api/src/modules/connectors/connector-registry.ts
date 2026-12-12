import { Injectable } from '@nestjs/common';
import { AppError } from '../../shared/errors/app-error';
import type { ResolvedTenant } from '../../shared/tenancy/tenant-resolver.service';
import type { StorefrontConnector } from './connector';

/**
 * Hands out the connector for a client. The Ubaa connector arrives with plan step 11; until then (and for a client
 * whose staff have not connected it yet) calls fail with `connector_not_configured`. Tests replace this provider
 * with one returning a FakeConnector.
 */
@Injectable()
export class ConnectorRegistry {
  forTenant(tenant: ResolvedTenant): StorefrontConnector {
    throw new AppError(503, 'connector_not_configured', { tenant: tenant.slug });
  }
}
