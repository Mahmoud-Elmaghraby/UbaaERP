import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { EventsModule } from './shared/events/events.module';
import { TenancyModule } from './shared/tenancy/tenancy.module';
import { PrismaModule } from './shared/database/prisma.module';
import { OutboxModule } from './shared/outbox/outbox.module';
import { StorageModule } from './shared/storage/storage.module';
import { PrintingModule } from './shared/printing/printing.module';
import { TreasuryMovementsModule } from './shared/treasury/treasury-movements';
import { LedgerChecksModule } from './shared/integrity/ledger-checks';
import { SupervisorApprovalModule } from './shared/auth/supervisor-approval';
import { SecretsEncryptionModule } from './shared/crypto/secrets-encryption.module';
import { AuthInfraModule } from './shared/auth/auth-infra.module';
import { EmailModule } from './shared/email/email.module';
import { PlansModule } from './shared/plans/plans.module';
import { AppSettingsModule } from './shared/app-settings/app-settings.module';
import { HealthController } from './shared/health/health.controller';
import { DesktopModule } from './shared/desktop/desktop.module';
import { SettingsModule } from './modules/settings/settings.module';
import { UsersPermissionsModule } from './modules/users-permissions/users-permissions.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { PurchasesModule } from './modules/purchases/purchases.module';
import { SalesModule } from './modules/sales/sales.module';
import { AccountingModule } from './modules/accounting/accounting.module';
import { AttachmentsModule } from './modules/attachments/attachments.module';
import { TreasuryModule } from './modules/treasury/treasury.module';
import { HrModule } from './modules/hr/hr.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { FleetModule } from './modules/fleet/fleet.module';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { SalesScopeInterceptor } from './shared/sales-scope/sales-scope.interceptor';
import { BranchAccessInterceptor } from './shared/branches/branch-access.interceptor';

/**
 * Root application module for the ERP API.
 *
 * Business modules are registered here as they are implemented, in the
 * build order fixed by CLAUDE.md §10: Settings + Users & Permissions →
 * Inventory → Purchases → Sales → Accounting. The first four are fully
 * built (backend + frontend) — see claude/purchases-module-status.md and
 * claude/sales-module-status.md. Accounting (step 5, the last module in
 * the fixed build order) has begun — Chart of Accounts + Fiscal
 * Years/Accounting Periods (Stage 1) so far, see
 * claude/accounting-module-status.md.
 *
 * EventsModule (the plain Event Bus, CLAUDE.md §2.6) is wired globally
 * starting from Inventory — the first module that needed cross-module
 * communication. PrismaModule + OutboxModule (the Outbox Pattern,
 * CLAUDE.md §2.7) are wired globally starting from Purchases Stage 7 —
 * the first genuinely financial event (purchase invoice posting).
 * SecretsEncryptionModule is wired globally starting from Sales — its
 * first consumer is ETA e-invoice credential storage (CLAUDE.md §8).
 *
 * AttachmentsModule (claude/attachments-strategy.md, 2026-09-12) is a
 * shared cross-cutting feature, not owned by any single business
 * module — registered here directly, same level as the business
 * modules, rather than imported into one of them.
 */
@Module({
  imports: [
    // Registered globally so ThrottlerGuard is available for DI wherever
    // it's applied (currently just AuthController — see its own comment).
    // 60 req/min is a generous default for normal API traffic; the login
    // route overrides this with its own much stricter @Throttle().
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }]),
    EventsModule,
    TenancyModule,
    PrismaModule,
    OutboxModule,
    StorageModule,
    PrintingModule,
    TreasuryMovementsModule,
    LedgerChecksModule,
    SupervisorApprovalModule,
    SecretsEncryptionModule,
    AuthInfraModule,
    EmailModule,
    PlansModule,
    AppSettingsModule,
    DesktopModule,
    SettingsModule,
    UsersPermissionsModule,
    InventoryModule,
    PurchasesModule,
    SalesModule,
    AccountingModule,
    TreasuryModule,
    HrModule,
    IntegrationsModule,
    FleetModule,
    AttachmentsModule,
  ],
  controllers: [HealthController],
  // Branch access (migration 0130) for every route; a no-op for users not limited to branches.
  // Reps' own records (migration 0146); a no-op for users who see every sales record.
  providers: [
    { provide: APP_INTERCEPTOR, useClass: BranchAccessInterceptor },
    { provide: APP_INTERCEPTOR, useClass: SalesScopeInterceptor },
  ],
})
export class AppModule {}
