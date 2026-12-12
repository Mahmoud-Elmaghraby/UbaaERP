import { Body, Controller, Get, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import { sfConnectorSettingsSchema, type SfConnectorSettings, type SfConnectorStatus } from '@erp-platform/contracts';
import { StaffAuthGuard } from '../../shared/auth/auth.guards';
import { CurrentTenant } from '../../shared/tenancy/request-context';
import type { ResolvedTenant } from '../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../shared/validation/zod-validation.pipe';
import { ConnectorError } from './connector';
import { ConnectorRegistry } from './connector-registry';
import { UbaaConnector } from './ubaa/ubaa-connector';

/**
 * Client settings (plan §6): the client's ERP URL, integration key and webhook secret — saved only after a
 * successful test against the ERP, so a typo never leaves the client disconnected. The key and secret never
 * come back out.
 */
@Controller('panel/v1/connector')
@UseGuards(StaffAuthGuard)
export class PanelConnectorController {
  constructor(private readonly connectors: ConnectorRegistry) {}

  @Get()
  async status(@CurrentTenant() tenant: ResolvedTenant): Promise<SfConnectorStatus> {
    return { ...(await this.connectors.describe(tenant)), test: null };
  }

  @Put()
  async save(
    @CurrentTenant() tenant: ResolvedTenant,
    @Body(new ZodValidationPipe(sfConnectorSettingsSchema)) body: SfConnectorSettings,
  ): Promise<SfConnectorStatus> {
    const test = await testConnection(new UbaaConnector(body));
    if (test.ok) await this.connectors.saveUbaaConfig(tenant, body);
    return { ...(await this.connectors.describe(tenant)), test };
  }

  /** Tests the saved settings. */
  @Post('test')
  @HttpCode(200)
  async test(@CurrentTenant() tenant: ResolvedTenant): Promise<SfConnectorStatus> {
    const connector = await this.connectors.forTenant(tenant);
    const test = connector instanceof UbaaConnector ? await testConnection(connector) : { ok: true, tenantName: null, keyName: null, error: null };
    return { ...(await this.connectors.describe(tenant)), test };
  }
}

async function testConnection(connector: UbaaConnector): Promise<NonNullable<SfConnectorStatus['test']>> {
  try {
    const me = await connector.whoAmI();
    return { ok: true, tenantName: me.tenantName, keyName: me.keyName, error: null };
  } catch (err) {
    return { ok: false, tenantName: null, keyName: null, error: err instanceof ConnectorError ? err.code : 'unreachable' };
  }
}
