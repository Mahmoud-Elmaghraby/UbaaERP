import { Module } from '@nestjs/common';
import { ShopProfileService } from './application/shop-profile.service';
import { AppShopController, PanelShopProfileController, PublicPagesController } from './presentation/shop.controllers';

/** The shop's own profile: contact details and privacy policy (review batch 2). Plain CRUD, no domain ceremony. */
@Module({ controllers: [PanelShopProfileController, AppShopController, PublicPagesController], providers: [ShopProfileService] })
export class ShopModule {}
