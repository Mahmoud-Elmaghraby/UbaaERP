import { Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { AppError } from '../../shared/errors/app-error';
import { TenantResolverService } from '../../shared/tenancy/tenant-resolver.service';
import { ConnectorRegistry } from '../connectors/connector-registry';
import { WebhookInboxService } from './webhook-inbox.service';

/**
 * `/webhooks/v1/:slug`: the URL a client's source (Ubaa) posts status events to. No user token: the connector verifies
 * the source's signature over the exact raw body. Unknown client or a bad signature -> 401 with nothing else.
 */
@Controller('webhooks/v1')
export class WebhooksController {
  constructor(
    private readonly tenants: TenantResolverService,
    private readonly connectors: ConnectorRegistry,
    private readonly inbox: WebhookInboxService,
  ) {}

  @Post(':slug')
  @HttpCode(200)
  async receive(@Param('slug') slug: string, @Req() req: RawBodyRequest<Request>) {
    const tenant = await this.tenants.bySlug(slug.toLowerCase());
    if (!tenant || !req.rawBody) throw new AppError(401, 'invalid_signature');
    const event = (await this.connectors.forTenant(tenant)).verifyWebhook(req.headers, req.rawBody);
    if (!event) throw new AppError(401, 'invalid_signature');
    return this.inbox.receive(tenant, event);
  }
}
