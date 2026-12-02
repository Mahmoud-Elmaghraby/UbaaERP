import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { auditLogSchema, type AuditLogDto, type PageDto } from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { AuditLogsService } from '../application/services/audit-logs.service';

@Controller('audit-logs')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('audit_logs.view')
export class AuditLogsController {
  constructor(
    private readonly service: AuditLogsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  async list(
    @CurrentTenantSchema() schema: string,
    @Query('userId') userId?: string,
    @Query('entityType') entityType?: string,
    @Query('entityId') entityId?: string,
    @Query('action') action?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('withTotal') withTotal?: string,
  ): Promise<AuditLogDto[] | PageDto<AuditLogDto>> {
    const db = this.connections.getClient(schema);
    const filters = {
      userId,
      // "a,b,c" = any of a module's entity types.
      ...(entityType?.includes(',') ? { entityTypes: entityType.split(',').filter(Boolean) } : { entityType }),
      entityId,
      action,
      from: from ? new Date(from) : undefined,
      // A bare date means the whole day.
      to: to ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999` : to) : undefined,
    };
    // `withTotal=true`: the page with the number of matching entries (the audit log page); otherwise the plain array
    // (a document's history, a user's recent activity).
    if (withTotal === 'true') {
      const page = await this.service.page(db, filters, limit ? Number(limit) : undefined, offset ? Number(offset) : undefined);
      return { ...page, items: page.items.map((l) => auditLogSchema.parse(l)), totals: [] };
    }
    const logs = await this.service.list(db, filters, limit ? Number(limit) : undefined, offset ? Number(offset) : undefined);
    return logs.map((l) => auditLogSchema.parse(l));
  }
}
