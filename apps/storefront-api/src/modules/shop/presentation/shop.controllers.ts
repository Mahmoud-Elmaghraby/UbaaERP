import { Body, Controller, Get, Header, NotFoundException, Param, Put, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { sfShopProfileSchema, type SfShopProfile } from '@erp-platform/contracts';
import { StaffAuthGuard } from '../../../shared/auth/auth.guards';
import { CurrentTenant } from '../../../shared/tenancy/request-context';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { TenantResolverService, type ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { ShopProfileService } from '../application/shop-profile.service';
import { privacyPageHtml } from '../domain/privacy-policy';

/** `/panel/v1/shop-profile`: staff edit how customers reach the shop, and the privacy policy. */
@Controller('panel/v1/shop-profile')
@UseGuards(StaffAuthGuard)
export class PanelShopProfileController {
  constructor(private readonly shop: ShopProfileService) {}

  @Get()
  view(@CurrentTenant() tenant: ResolvedTenant) {
    return this.shop.view(tenant);
  }

  @Put()
  save(@CurrentTenant() tenant: ResolvedTenant, @Body(new ZodValidationPipe(sfShopProfileSchema)) body: SfShopProfile) {
    return this.shop.save(tenant, body);
  }
}

/** `/app/v1/shop`: no sign-in needed — the login and "waiting for approval" screens offer "contact the shop" too. */
@Controller('app/v1/shop')
@UseGuards(ThrottlerGuard, TenantGuard)
export class AppShopController {
  constructor(private readonly shop: ShopProfileService) {}

  @Get()
  info(@CurrentTenant() tenant: ResolvedTenant) {
    return this.shop.info(tenant);
  }
}

/** `/p/:slug/privacy`: the public privacy-policy page the store listings link to (no app, no header). */
@Controller('p')
@UseGuards(ThrottlerGuard)
export class PublicPagesController {
  constructor(
    private readonly shop: ShopProfileService,
    private readonly tenants: TenantResolverService,
  ) {}

  @Get(':slug/privacy')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async privacy(@Param('slug') slug: string): Promise<string> {
    const tenant = await this.tenants.bySlug(slug.trim().toLowerCase());
    if (!tenant) throw new NotFoundException();
    const info = await this.shop.info(tenant);
    return privacyPageHtml(info.name, info.privacyPolicy);
  }
}
