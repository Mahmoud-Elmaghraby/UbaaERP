import { Module } from '@nestjs/common';
import { SharedAuthModule } from '../../shared/auth/shared-auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomerAdminService } from './application/customer-admin.service';
import { CustomerAuthService } from './application/customer-auth.service';
import { SessionIssuer } from './application/session-issuer';
import { StaffAuthService } from './application/staff-auth.service';
import { CustomerAccountsRepository } from './infrastructure/customer-accounts.repository';
import { AppAuthController, AppMeController } from './presentation/app-auth.controller';
import { PanelAuthController, PanelCustomersController } from './presentation/panel-customers.controller';

/** The end customers' own auth realm + the staff who manage it (plan §5–§6). */
@Module({
  imports: [SharedAuthModule, CatalogModule],
  controllers: [AppAuthController, AppMeController, PanelAuthController, PanelCustomersController],
  providers: [CustomerAccountsRepository, SessionIssuer, CustomerAuthService, CustomerAdminService, StaffAuthService],
})
export class CustomersModule {}
