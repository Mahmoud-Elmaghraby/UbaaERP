import { Controller, Get, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { IntegrationScope, IntegrationWhoAmIDto } from '@erp-platform/contracts';
import { CurrentIntegration } from './current-integration.decorator';
import { IntegrationKeyGuard, type IntegrationPrincipal } from './integration-key.guard';

/**
 * `/integration/v1` (storefront plan §4.3): the API an outside system calls with an integration key — never a user
 * JWT. Rate-limited per caller. The data endpoints arrive in plan steps 8–9; `me` is the connection test.
 */
@UseGuards(ThrottlerGuard, IntegrationKeyGuard)
@Throttle({ default: { limit: 300, ttl: 60_000 } })
@Controller('integration/v1')
export class IntegrationV1Controller {
  @Get('me')
  me(@CurrentIntegration() principal: IntegrationPrincipal): IntegrationWhoAmIDto {
    return { tenantName: principal.tenantName, keyName: principal.keyName, scopes: principal.scopes as IntegrationScope[] };
  }
}
