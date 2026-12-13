import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  sfApproveCustomerSchema,
  sfCustomerStatusSchema,
  sfInviteCustomerSchema,
  sfRejectCustomerSchema,
  sfStaffLoginSchema,
  type SfApproveCustomerInput,
  type SfCustomerStatus,
  type SfInviteCustomerInput,
  type SfRejectCustomerInput,
  type SfStaffLoginInput,
} from '@erp-platform/contracts';
import { StaffAuthGuard } from '../../../shared/auth/auth.guards';
import { CurrentStaff, CurrentTenant, type AuthenticatedStaff } from '../../../shared/tenancy/request-context';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { CustomerAdminService } from '../application/customer-admin.service';
import { StaffAuthService } from '../application/staff-auth.service';

@Controller('panel/v1/auth')
@UseGuards(ThrottlerGuard, TenantGuard)
export class PanelAuthController {
  constructor(private readonly auth: StaffAuthService) {}

  @Post('login')
  @HttpCode(200)
  login(@CurrentTenant() tenant: ResolvedTenant, @Body(new ZodValidationPipe(sfStaffLoginSchema)) body: SfStaffLoginInput) {
    return this.auth.login(tenant, body);
  }
}

/** `/panel/v1/customers`: staff invite, approve/link, reject, disable and re-enable customer accounts (plan §6). */
@Controller('panel/v1/customers')
@UseGuards(StaffAuthGuard)
export class PanelCustomersController {
  constructor(private readonly admin: CustomerAdminService) {}

  @Get()
  list(@CurrentTenant() tenant: ResolvedTenant, @Query('status', new ZodValidationPipe(sfCustomerStatusSchema.optional())) status?: SfCustomerStatus) {
    return this.admin.list(tenant, status);
  }

  @Post('invites')
  invite(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentStaff() staff: AuthenticatedStaff,
    @Body(new ZodValidationPipe(sfInviteCustomerSchema)) body: SfInviteCustomerInput,
  ) {
    return this.admin.invite(tenant, staff, body);
  }

  @Post(':id/reinvite')
  @HttpCode(200)
  reinvite(@CurrentTenant() tenant: ResolvedTenant, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.admin.reinvite(tenant, id);
  }

  @Post(':id/reset-password')
  @HttpCode(200)
  resetPassword(@CurrentTenant() tenant: ResolvedTenant, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.admin.resetPassword(tenant, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(sfApproveCustomerSchema)) body: SfApproveCustomerInput,
  ) {
    return this.admin.approve(tenant, staff, id, body);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @CurrentTenant() tenant: ResolvedTenant,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(sfRejectCustomerSchema)) body: SfRejectCustomerInput,
  ) {
    return this.admin.reject(tenant, id, body.reason);
  }

  @Post(':id/disable')
  @HttpCode(200)
  disable(@CurrentTenant() tenant: ResolvedTenant, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.admin.disable(tenant, id);
  }

  @Post(':id/enable')
  @HttpCode(200)
  enable(@CurrentTenant() tenant: ResolvedTenant, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.admin.enable(tenant, id);
  }
}
