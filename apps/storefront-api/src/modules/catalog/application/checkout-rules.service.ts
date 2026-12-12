import { Injectable } from '@nestjs/common';
import type { MoneyDto, SfCheckoutChecksDto } from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import { sql, type Kysely } from 'kysely';
import type { StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import type { AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ConnectorError, type CustomerContext } from '../../connectors/connector';
import { ConnectorRegistry } from '../../connectors/connector-registry';
import { evaluateCheckout } from '../domain/checkout-rules';

// Not imported from catalog-read.service: that file depends on this one.
const toMoneyDto = (m: Money): MoneyDto => ({ amountMinorUnits: m.toMinorUnits().toString(), currency: m.currency });

/** Storefront orders the source has not confirmed yet: not in its `committed` figure, so counted here. */
const UNCONFIRMED_STATUSES = ['submitted', 'received'] as const;

export interface CheckoutRules {
  minimumOrder: Money | null;
  checks: SfCheckoutChecksDto;
}

/**
 * The shop's minimum-order and credit rules for a cart (tier A2): the customer's position is read live from the
 * source (financial figures are never cached here), then evaluateCheckout. If the source can't be reached the cart is
 * not judged here (null) and an order still goes through as a draft — the staff's own credit check at confirm in the
 * ERP stays the last word.
 */
@Injectable()
export class CheckoutRulesService {
  constructor(
    private readonly connectors: ConnectorRegistry,
    private readonly connections: StorefrontConnectionManager,
  ) {}

  /** null = the source could not be reached, or no longer knows this customer. */
  async customerContext(tenant: ResolvedTenant, customer: AuthenticatedCustomer): Promise<CustomerContext | null> {
    try {
      return await (await this.connectors.forTenant(tenant)).getCustomerContext(customer.sourceCustomerId);
    } catch (err) {
      if (err instanceof ConnectorError) return null;
      throw err;
    }
  }

  /** Pass the order's transaction from checkout, after locking the customer, so two submits at once both count. */
  async evaluate(
    db: Kysely<StorefrontTenantDatabase>,
    customer: AuthenticatedCustomer,
    context: CustomerContext,
    total: Money | null,
  ): Promise<CheckoutRules> {
    const currency = context.balance.currency;
    const { sum } = await db
      .selectFrom('orders')
      .select(sql<string>`coalesce(sum(total_minor), 0)::text`.as('sum'))
      .where('customer_id', '=', customer.id)
      .where('status', 'in', UNCONFIRMED_STATUSES)
      .where('currency', '=', currency)
      .executeTakeFirstOrThrow();
    const r = evaluateCheckout({
      total,
      minimumOrder: context.minimumOrder,
      creditLimit: context.creditLimit,
      balance: context.balance,
      committed: context.credit.committed,
      openOrders: Money.fromMinorUnits(BigInt(sum), currency),
      mode: context.credit.mode,
      overdueMode: context.credit.overdueMode,
      overdueCount: context.credit.overdueCount,
    });
    return {
      minimumOrder: context.minimumOrder,
      checks: {
        belowMinimum: r.belowMinimum,
        creditMode: context.credit.mode,
        creditLimit: context.creditLimit ? toMoneyDto(context.creditLimit) : null,
        availableCredit: r.availableMinor === null ? null : toMoneyDto(Money.fromMinorUnits(r.availableMinor, currency)),
        overLimit: r.overLimit,
        overdueMode: context.credit.overdueMode,
        overdueCount: context.credit.overdueCount,
        overdueAmount: toMoneyDto(context.credit.overdueAmount),
        hasOverdue: r.hasOverdue,
        blocked: r.blocked,
      },
    };
  }

  /** For a quote: read the context and evaluate outside any transaction; null = not judged here. */
  async forQuote(tenant: ResolvedTenant, customer: AuthenticatedCustomer, total: Money | null): Promise<CheckoutRules | null> {
    const context = await this.customerContext(tenant, customer);
    if (!context) return null;
    return this.evaluate(this.connections.getClient(tenant.schemaName), customer, context, total);
  }
}
