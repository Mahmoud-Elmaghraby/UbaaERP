import { Injectable } from '@nestjs/common';
import type { SfAccountContextDto, SfInvoiceDocumentDto, SfOpenInvoiceDto, SfStatementDto, SfStatementQuery } from '@erp-platform/contracts';
import type { OpenInvoice } from '../../connectors/connector';
import { AppError } from '../../../shared/errors/app-error';
import type { AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { toMoneyDto } from '../../catalog/application/catalog-read.service';
import { ConnectorRegistry } from '../../connectors/connector-registry';
import { CheckoutRulesService } from '../../catalog/application/checkout-rules.service';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';

/**
 * The customer's own account, read live from the source (plan §5 screen 6): balance and credit, the statement and
 * open invoices. Nothing is cached here: these are financial figures and the source is their only owner. A source
 * failure surfaces as 502 source_unavailable (ConnectorErrorFilter); the app shows a retry.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly connectors: ConnectorRegistry,
    private readonly checkout: CheckoutRulesService,
    private readonly connections: StorefrontConnectionManager,
  ) {}

  async context(tenant: ResolvedTenant, customer: AuthenticatedCustomer): Promise<SfAccountContextDto> {
    const c = await (await this.connectors.forTenant(tenant)).getCustomerContext(customer.sourceCustomerId);
    if (!c) throw new AppError(404, 'source_customer_missing');
    const rules = await this.checkout.evaluate(this.connections.getClient(tenant.schemaName), customer, c, null);
    return {
      creditLimit: c.creditLimit ? toMoneyDto(c.creditLimit) : null,
      balance: toMoneyDto(c.balance),
      availableCredit: rules.checks.availableCredit,
      minimumOrder: c.minimumOrder ? toMoneyDto(c.minimumOrder) : null,
    };
  }

  async statement(tenant: ResolvedTenant, customer: AuthenticatedCustomer, period: SfStatementQuery): Promise<SfStatementDto> {
    const s = await (await this.connectors.forTenant(tenant)).getStatement(customer.sourceCustomerId, period);
    return {
      from: s.from,
      to: s.to,
      openingBalance: toMoneyDto(s.openingBalance),
      rows: s.rows.map((r) => ({
        date: r.date,
        kind: r.kind,
        number: r.number,
        dueDate: r.dueDate,
        debit: toMoneyDto(r.debit),
        credit: toMoneyDto(r.credit),
        balance: toMoneyDto(r.balance),
      })),
      totalDebit: toMoneyDto(s.totalDebit),
      totalCredit: toMoneyDto(s.totalCredit),
      closingBalance: toMoneyDto(s.closingBalance),
    };
  }

  async openInvoices(tenant: ResolvedTenant, customer: AuthenticatedCustomer): Promise<SfOpenInvoiceDto[]> {
    const rows = await (await this.connectors.forTenant(tenant)).listOpenInvoices(customer.sourceCustomerId);
    return rows.map(toOpenInvoiceDto);
  }

  /** One of the customer's posted invoices as the source prints it (tier A4); the source checks it is his. */
  async invoice(tenant: ResolvedTenant, customer: AuthenticatedCustomer, sourceInvoiceId: string): Promise<SfInvoiceDocumentDto> {
    const doc = await (await this.connectors.forTenant(tenant)).getInvoiceDocument(customer.sourceCustomerId, sourceInvoiceId);
    if (!doc) throw new AppError(404, 'invoice_not_found');
    return doc;
  }
}

export function toOpenInvoiceDto(i: OpenInvoice): SfOpenInvoiceDto {
  return {
    id: i.sourceInvoiceId,
    number: i.number,
    invoiceDate: i.invoiceDate,
    dueDate: i.dueDate,
    total: toMoneyDto(i.total),
    outstanding: toMoneyDto(i.outstanding),
    overdueDays: i.overdueDays,
  };
}
