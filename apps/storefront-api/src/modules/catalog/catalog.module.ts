import { Module } from '@nestjs/common';
import { CatalogReadService } from './application/catalog-read.service';
import { CheckoutRulesService } from './application/checkout-rules.service';
import { CatalogSyncService } from './application/catalog-sync.service';
import { CatalogSyncWorker } from './application/catalog-sync.worker';
import { FavouritesService } from './application/favourites.service';
import { AppCatalogController, AppFavouritesController, PanelCatalogController } from './presentation/catalog.controllers';

/** Catalogue cache, panel overrides, sync from the source, and cart pricing (plan §2.2, §5). */
@Module({
  controllers: [AppCatalogController, AppFavouritesController, PanelCatalogController],
  providers: [CatalogReadService, CatalogSyncService, CatalogSyncWorker, CheckoutRulesService, FavouritesService],
  exports: [CatalogReadService, CatalogSyncService, CheckoutRulesService],
})
export class CatalogModule {}
