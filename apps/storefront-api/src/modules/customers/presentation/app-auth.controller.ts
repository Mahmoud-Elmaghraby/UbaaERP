import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  sfAcceptInviteSchema,
  sfChangePasswordSchema,
  sfDeleteAccountSchema,
  sfLoginSchema,
  sfRefreshSchema,
  sfResetPasswordSchema,
  sfSignupSchema,
  sfUpdateProfileSchema,
  type SfAcceptInviteInput,
  type SfChangePasswordInput,
  type SfDeleteAccountInput,
  type SfLoginInput,
  type SfRefreshInput,
  type SfResetPasswordInput,
  type SfSignupInput,
  type SfUpdateProfileInput,
} from '@erp-platform/contracts';
import { CustomerAuthGuard } from '../../../shared/auth/auth.guards';
import { CurrentCustomer, CurrentTenant, type AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { CustomerAuthService } from '../application/customer-auth.service';

/** `/app/v1/auth`: the customer app's sign-in (plan §5). Rate-limited per IP on top of the account lockout. */
@Controller('app/v1/auth')
@UseGuards(ThrottlerGuard, TenantGuard)
export class AppAuthController {
  constructor(private readonly auth: CustomerAuthService) {}

  @Post('signup')
  signup(@CurrentTenant() tenant: ResolvedTenant, @Body(new ZodValidationPipe(sfSignupSchema)) body: SfSignupInput) {
    return this.auth.signup(tenant, body);
  }

  @Post('accept-invite')
  @HttpCode(200)
  acceptInvite(@CurrentTenant() tenant: ResolvedTenant, @Body(new ZodValidationPipe(sfAcceptInviteSchema)) body: SfAcceptInviteInput) {
    return this.auth.acceptInvite(tenant, body);
  }

  @Post('login')
  @HttpCode(200)
  login(@CurrentTenant() tenant: ResolvedTenant, @Body(new ZodValidationPipe(sfLoginSchema)) body: SfLoginInput) {
    return this.auth.login(tenant, body);
  }

  @Post('reset-password')
  @HttpCode(200)
  resetPassword(@CurrentTenant() tenant: ResolvedTenant, @Body(new ZodValidationPipe(sfResetPasswordSchema)) body: SfResetPasswordInput) {
    return this.auth.resetPassword(tenant, body);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@CurrentTenant() tenant: ResolvedTenant, @Body(new ZodValidationPipe(sfRefreshSchema)) body: SfRefreshInput) {
    return this.auth.refresh(tenant, body);
  }
}

/** `/app/v1/me`: the signed-in customer's own account; everything is scoped by the token's customer id. */
@Controller('app/v1/me')
@UseGuards(CustomerAuthGuard)
export class AppMeController {
  constructor(private readonly auth: CustomerAuthService) {}

  @Get()
  me(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.auth.me(tenant, customer.id);
  }

  @Put()
  updateProfile(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Body(new ZodValidationPipe(sfUpdateProfileSchema)) body: SfUpdateProfileInput,
  ) {
    return this.auth.updateProfile(tenant, customer.id, body);
  }

  @Post('password')
  @HttpCode(204)
  async changePassword(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Body(new ZodValidationPipe(sfChangePasswordSchema)) body: SfChangePasswordInput,
  ): Promise<void> {
    await this.auth.changePassword(tenant, customer.id, customer.sessionId, body);
  }

  /** Delete the account (app-store rule). POST, not DELETE: it carries the password in its body. */
  @Post('delete')
  @HttpCode(204)
  async deleteAccount(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Body(new ZodValidationPipe(sfDeleteAccountSchema)) body: SfDeleteAccountInput,
  ): Promise<void> {
    await this.auth.deleteAccount(tenant, customer.id, body.password);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer): Promise<void> {
    await this.auth.logout(tenant, customer.id, customer.sessionId);
  }

  @Get('sessions')
  sessions(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.auth.listSessions(tenant, customer.id, customer.sessionId);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  async revoke(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.auth.revokeSession(tenant, customer.id, id);
  }
}
