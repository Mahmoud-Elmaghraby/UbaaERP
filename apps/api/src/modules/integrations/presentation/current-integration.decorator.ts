import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { IntegrationPrincipal } from './integration-key.guard';

/** The integration principal IntegrationKeyGuard attached (only valid behind that guard). */
export const CurrentIntegration = createParamDecorator((_: unknown, ctx: ExecutionContext): IntegrationPrincipal => {
  const principal = ctx.switchToHttp().getRequest<{ integration?: IntegrationPrincipal }>().integration;
  if (!principal) throw new Error('IntegrationKeyGuard missing on this route');
  return principal;
});
