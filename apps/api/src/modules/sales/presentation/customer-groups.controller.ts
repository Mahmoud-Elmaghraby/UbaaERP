import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, UseGuards } from '@nestjs/common';
import { saveCustomerGroupSchema, type CustomerGroupDto, type SaveCustomerGroupDto } from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { CustomerGroupsService } from '../application/services/customer-groups.service';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';

/**
 * Customer groups (migration 0135). No PlanFeatureGuard, same reasoning as CustomersController:
 * customer master data every Sales plan needs (the receivable account only matters with
 * Accounting on, and Accounting's own listeners are feature-gated).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditChanges('sales', 'customer_group', { table: 'customer_groups' })
@Controller('customer-groups')
export class CustomerGroupsController {
  constructor(
    private readonly groups: CustomerGroupsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions(S.view)
  list(@CurrentTenantSchema() schema: string): Promise<CustomerGroupDto[]> {
    return this.groups.list(this.connections.getClient(schema));
  }

  @Post()
  @RequirePermissions(S.settingsManage)
  create(
    @CurrentTenantSchema() schema: string,
    @Body(new ZodValidationPipe(saveCustomerGroupSchema)) body: SaveCustomerGroupDto,
  ): Promise<CustomerGroupDto> {
    return this.groups.save(this.connections.getClient(schema), null, body);
  }

  @Put(':id')
  @RequirePermissions(S.settingsManage)
  update(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(saveCustomerGroupSchema)) body: SaveCustomerGroupDto,
  ): Promise<CustomerGroupDto> {
    return this.groups.save(this.connections.getClient(schema), id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(S.settingsManage)
  async delete(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    await this.groups.delete(this.connections.getClient(schema), id);
  }
}
