import { Body, Controller, HttpCode, Put, UseGuards } from '@nestjs/common';
import { sfPushTokenSchema, type SfPushTokenInput } from '@erp-platform/contracts';
import { CustomerAuthGuard } from '../../../shared/auth/auth.guards';
import { CurrentCustomer, CurrentTenant, type AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { PushTokensService } from '../application/push-tokens.service';

/** `/app/v1/me/push-token`: this phone's Expo push token, for order-status notifications (tier A3). */
@Controller('app/v1/me/push-token')
@UseGuards(CustomerAuthGuard)
export class PushTokenController {
  constructor(private readonly tokens: PushTokensService) {}

  @Put()
  @HttpCode(204)
  async set(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Body(new ZodValidationPipe(sfPushTokenSchema)) body: SfPushTokenInput,
  ): Promise<void> {
    await this.tokens.set(tenant, customer, body.token);
  }
}
