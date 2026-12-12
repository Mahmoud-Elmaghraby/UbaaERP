import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { AccountService } from './application/account.service';
import { AppAccountController } from './presentation/account.controller';

/** The customer's account read from the source: balance / credit, statement, open invoices (plan §5 screen 6). */
@Module({ imports: [CatalogModule], controllers: [AppAccountController], providers: [AccountService] })
export class AccountModule {}
