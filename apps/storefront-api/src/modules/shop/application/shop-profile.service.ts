import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { SfShopInfoDto, SfShopProfile, SfShopProfileViewDto } from '@erp-platform/contracts';
import { STOREFRONT_ENV } from '../../../config/env.provider';
import type { StorefrontEnv } from '../../../config/env';
import { PrismaService } from '../../../database/public/prisma.service';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { defaultPrivacyPolicy } from '../domain/privacy-policy';

/**
 * The shop's contact details and privacy policy (review batch 2, owner 2026-12-13): staff edit them in the panel, the
 * app shows them under "contact the shop", and the policy also has a public page for the store listings.
 */
@Injectable()
export class ShopProfileService {
  constructor(
    private readonly connections: StorefrontConnectionManager,
    private readonly prisma: PrismaService,
    @Inject(STOREFRONT_ENV) private readonly env: StorefrontEnv,
  ) {}

  async view(tenant: ResolvedTenant): Promise<SfShopProfileViewDto> {
    const row = await this.row(tenant);
    return {
      profile: {
        displayName: row?.display_name ?? null,
        phone: row?.phone ?? null,
        whatsapp: row?.whatsapp ?? null,
        address: row?.address ?? null,
        privacyPolicy: row?.privacy_policy ?? null,
      },
      defaultPrivacyPolicy: defaultPrivacyPolicy(await this.shopName(tenant, row?.display_name ?? null)),
      privacyUrl: this.privacyUrl(tenant),
    };
  }

  async save(tenant: ResolvedTenant, input: SfShopProfile): Promise<SfShopProfileViewDto> {
    const values = {
      display_name: input.displayName,
      phone: input.phone,
      whatsapp: input.whatsapp,
      address: input.address,
      privacy_policy: input.privacyPolicy,
    };
    await this.connections
      .getClient(tenant.schemaName)
      .insertInto('shop_profile')
      .values({ id: 1, ...values })
      .onConflict((oc) => oc.column('id').doUpdateSet({ ...values, updated_at: sql<Date>`now()` }))
      .execute();
    return this.view(tenant);
  }

  /** What the app shows; the policy is never empty (the ready-made text until staff write their own). */
  async info(tenant: ResolvedTenant): Promise<SfShopInfoDto> {
    const row = await this.row(tenant);
    const name = await this.shopName(tenant, row?.display_name ?? null);
    return {
      name,
      phone: row?.phone ?? null,
      whatsapp: row?.whatsapp ?? null,
      address: row?.address ?? null,
      privacyPolicy: row?.privacy_policy ?? defaultPrivacyPolicy(name),
      privacyUrl: this.privacyUrl(tenant),
    };
  }

  private row(tenant: ResolvedTenant) {
    return this.connections.getClient(tenant.schemaName).selectFrom('shop_profile').selectAll().where('id', '=', 1).executeTakeFirst();
  }

  private async shopName(tenant: ResolvedTenant, displayName: string | null): Promise<string> {
    if (displayName) return displayName;
    const row = await this.prisma.storefrontTenant.findUnique({ where: { id: tenant.id }, select: { name: true } });
    return row?.name ?? tenant.slug;
  }

  private privacyUrl(tenant: ResolvedTenant): string {
    const base = (this.env.STOREFRONT_PUBLIC_URL ?? `http://localhost:${this.env.STOREFRONT_PORT}`).replace(/\/+$/, '');
    return `${base}/p/${encodeURIComponent(tenant.slug)}/privacy`;
  }
}
