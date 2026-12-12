import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import {
  integrationCreateKeySchema,
  type IntegrationCreateKeyInput,
  type IntegrationKeyCreatedDto,
  type IntegrationKeyDto,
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
import { IntegrationKeysService } from '../application/integration-keys.service';

/** Settings → Integrations (storefront plan §4.6): the tenant's integration API keys. Owner/Admin permission only. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.STOREFRONT)
@RequirePermissions('settings.integrations.manage')
@AuditChanges('settings', 'integration_key', { table: 'integration_api_keys' })
@Controller('integrations/keys')
export class IntegrationKeysController {
  constructor(private readonly keys: IntegrationKeysService) {}

  @Get()
  list(@CurrentTenantSchema() schema: string): Promise<IntegrationKeyDto[]> {
    return this.keys.list(schema);
  }

  /** The full key is in this response only; it is never stored or shown again. */
  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(integrationCreateKeySchema)) body: IntegrationCreateKeyInput,
  ): Promise<IntegrationKeyCreatedDto> {
    return this.keys.create(schema, user.sub, body);
  }

  @Post(':id/revoke')
  revoke(@CurrentTenantSchema() schema: string, @CurrentUser() user: JwtAccessPayload, @Param('id', new ParseUUIDPipe()) id: string): Promise<IntegrationKeyDto> {
    return this.keys.revoke(schema, user.sub, id);
  }
}
