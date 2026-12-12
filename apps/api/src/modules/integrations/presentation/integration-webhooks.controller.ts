import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import {
  integrationSaveWebhookSchema,
  type IntegrationSaveWebhookInput,
  type IntegrationWebhookCreatedDto,
  type IntegrationWebhookDeliveryDto,
  type IntegrationWebhookSubscriptionDto,
} from '@erp-platform/contracts';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { WebhookSubscriptionsService } from '../application/webhook-subscriptions.service';

/** Settings → Integrations (storefront plan §4.6): webhook URL + secret, and what was sent. Owner/Admin only. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.STOREFRONT)
@RequirePermissions('settings.integrations.manage')
@AuditChanges('settings', 'webhook_subscription', { table: 'webhook_subscriptions' })
@Controller('integrations/webhooks')
export class IntegrationWebhooksController {
  constructor(private readonly webhooks: WebhookSubscriptionsService) {}

  @Get()
  list(@CurrentTenantSchema() schema: string): Promise<IntegrationWebhookSubscriptionDto[]> {
    return this.webhooks.list(schema);
  }

  /** The signing secret is in this response only. */
  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(integrationSaveWebhookSchema)) body: IntegrationSaveWebhookInput,
  ): Promise<IntegrationWebhookCreatedDto> {
    return this.webhooks.create(schema, user.sub, body);
  }

  @Put(':id')
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(integrationSaveWebhookSchema)) body: IntegrationSaveWebhookInput,
  ): Promise<IntegrationWebhookCreatedDto> {
    return this.webhooks.update(schema, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    return this.webhooks.remove(schema, id);
  }

  @Get('deliveries')
  deliveries(@CurrentTenantSchema() schema: string): Promise<IntegrationWebhookDeliveryDto[]> {
    return this.webhooks.deliveries(schema);
  }

  @Post('deliveries/:id/retry')
  retry(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<IntegrationWebhookDeliveryDto> {
    return this.webhooks.retry(schema, id);
  }
}
