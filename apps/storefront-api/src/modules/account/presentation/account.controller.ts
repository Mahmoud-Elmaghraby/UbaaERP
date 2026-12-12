import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { sfOpenInvoiceSchema, sfStatementQuerySchema, type SfStatementQuery } from '@erp-platform/contracts';
import { CustomerAuthGuard } from '../../../shared/auth/auth.guards';
import { CurrentCustomer, CurrentTenant, type AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { AccountService } from '../application/account.service';

/** `/app/v1/account`: the signed-in customer's own balance, statement and open invoices; never another's. */
@Controller('app/v1/account')
@UseGuards(CustomerAuthGuard)
export class AppAccountController {
  constructor(private readonly account: AccountService) {}

  @Get('context')
  context(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.account.context(tenant, customer);
  }

  @Get('statement')
  statement(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Query(new ZodValidationPipe(sfStatementQuerySchema)) query: SfStatementQuery,
  ) {
    return this.account.statement(tenant, customer, query);
  }

  @Get('open-invoices')
  openInvoices(@CurrentTenant() tenant: ResolvedTenant, @CurrentCustomer() customer: AuthenticatedCustomer) {
    return this.account.openInvoices(tenant, customer);
  }

  @Get('invoices/:id')
  invoice(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentCustomer() customer: AuthenticatedCustomer,
    @Param('id', new ZodValidationPipe(sfOpenInvoiceSchema.shape.id)) id: string,
  ) {
    return this.account.invoice(tenant, customer, id);
  }
}
