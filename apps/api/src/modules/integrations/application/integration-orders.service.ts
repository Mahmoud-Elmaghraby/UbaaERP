import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { IntegrationCreateSalesOrderInput, IntegrationSalesOrderDto } from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { BusinessRuleError, isPostgresUniqueViolation } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { SalePricingService } from '../../sales/application/services/sale-pricing.service';
import { SalesOrdersService } from '../../sales/application/services/sales-orders.service';

export const STOREFRONT_SOURCE = 'storefront';

/**
 * Orders from the storefront (plan §4.3–4.4): a DRAFT sales order the client's staff review in Ubaa, priced by the
 * ERP's own rules (the customer's list, shared-kernel pricer) — the storefront sends no price. Idempotent on the
 * caller's Idempotency-Key; one storefront order number can only ever become one sales order. The credit limit
 * applies as always, when staff confirm.
 */
@Injectable()
export class IntegrationOrdersService {
  constructor(
    private readonly salesOrders: SalesOrdersService,
    private readonly pricing: SalePricingService,
  ) {}

  /** `created` false = the same key was sent before: the first order, nothing new. */
  async create(
    db: Kysely<TenantDatabase>,
    schema: string,
    input: IntegrationCreateSalesOrderInput,
    idempotencyKey: string,
    integrationKeyId: string,
  ): Promise<{ order: IntegrationSalesOrderDto; created: boolean }> {
    const existing = await this.findByKey(db, idempotencyKey);
    if (existing) return { order: await this.toDto(db, existing, input.externalRef), created: false };

    const branch = await db.selectFrom('branches').select(['id', 'is_active']).where('id', '=', input.branchId).executeTakeFirst();
    if (!branch || !branch.is_active) throw entityNotFound('BRANCH', input.branchId);
    const customer = await db
      .selectFrom('customers')
      .select(['id', 'is_active', 'is_system_default'])
      .where('id', '=', input.customerId)
      .executeTakeFirst();
    if (!customer || customer.is_system_default) throw entityNotFound('CUSTOMER', input.customerId);
    if (!customer.is_active) {
      throw new BusinessRuleError(`Customer "${input.customerId}" is inactive.`, { code: 'INTEGRATION.CUSTOMER_INACTIVE', params: { id: input.customerId } });
    }

    const { pricer, currency } = await this.pricing.forCustomer(db, input.customerId);
    const variants = await this.pricing.loadVariants(db, [...new Set(input.lines.map((line) => line.productVariantId))]);
    const lines = input.lines.map((line) => {
      const variant = variants.get(line.productVariantId);
      if (!variant) throw entityNotFound('PRODUCT_VARIANT', line.productVariantId);
      if (line.unitOfMeasureId && !variant.units.some((unit) => unit.unitOfMeasureId === line.unitOfMeasureId)) {
        throw new BusinessRuleError(`Unit "${line.unitOfMeasureId}" is not a unit of variant "${line.productVariantId}".`, {
          code: 'INTEGRATION.UNKNOWN_UNIT',
          params: { variantId: line.productVariantId, unitId: line.unitOfMeasureId },
        });
      }
      const minor = pricer(variant, line.unitOfMeasureId, String(line.quantity));
      if (minor === null) {
        throw new BusinessRuleError(`Variant "${line.productVariantId}" has no sale price for this customer.`, {
          code: 'INTEGRATION.NO_PRICE',
          params: { variantId: line.productVariantId },
        });
      }
      return {
        productVariantId: line.productVariantId,
        quantity: line.quantity,
        unitPrice: Money.fromMinorUnits(BigInt(minor), currency),
        unitOfMeasureId: line.unitOfMeasureId,
        notes: line.notes,
      };
    });

    try {
      const order = await this.salesOrders.create(
        db,
        {
          customerId: input.customerId,
          branchId: input.branchId,
          notes: input.notes,
          lines,
          origin: { source: STOREFRONT_SOURCE, externalRef: input.externalRef, externalKey: idempotencyKey },
        },
        schema,
      );
      // Audited with the key that placed it (no user behind an integration call).
      await db
        .insertInto('audit_logs')
        .values({
          id: randomUUID(),
          user_id: null,
          action: 'created',
          entity_type: 'sales_order',
          entity_id: order.id,
          metadata: JSON.stringify({ via: 'integration', integrationKeyId, externalRef: input.externalRef, soNumber: order.soNumber }),
        })
        .execute();
      return { order: await this.toDto(db, order.id), created: true };
    } catch (err) {
      if (!isPostgresUniqueViolation(err)) throw err;
      // Two calls with the same key at once: the other one won.
      const winner = await this.findByKey(db, idempotencyKey);
      if (winner) return { order: await this.toDto(db, winner), created: false };
      throw new BusinessRuleError(`Storefront order "${input.externalRef}" was already sent with another key.`, {
        code: 'INTEGRATION.DUPLICATE_EXTERNAL_REF',
        params: { externalRef: input.externalRef },
      });
    }
  }

  async get(db: Kysely<TenantDatabase>, id: string): Promise<IntegrationSalesOrderDto> {
    const order = await this.webhookOrder(db, id);
    if (!order) throw entityNotFound('SALES_ORDER', id);
    return order;
  }

  /** The order as the storefront sees it; null when it is not a storefront order (nothing to tell). */
  async webhookOrder(db: Kysely<TenantDatabase>, id: string): Promise<IntegrationSalesOrderDto | null> {
    const row = await db.selectFrom('sales_orders').select('source').where('id', '=', id).executeTakeFirst();
    if (!row || row.source !== STOREFRONT_SOURCE) return null;
    return this.toDto(db, id);
  }

  private async findByKey(db: Kysely<TenantDatabase>, key: string): Promise<string | null> {
    const row = await db
      .selectFrom('sales_orders')
      .select('id')
      .where('source', '=', STOREFRONT_SOURCE)
      .where('external_key', '=', key)
      .executeTakeFirst();
    return row?.id ?? null;
  }

  private async toDto(db: Kysely<TenantDatabase>, id: string, expectRef?: string): Promise<IntegrationSalesOrderDto> {
    const order = await this.salesOrders.getById(db, id);
    const meta = await db.selectFrom('sales_orders').select(['external_ref', 'updated_at']).where('id', '=', id).executeTakeFirstOrThrow();
    if (expectRef !== undefined && meta.external_ref !== expectRef) {
      throw new BusinessRuleError(`Idempotency-Key was already used for storefront order "${meta.external_ref}".`, {
        code: 'INTEGRATION.IDEMPOTENCY_KEY_REUSED',
        params: { externalRef: meta.external_ref ?? '' },
      });
    }
    const invoiced = await db
      .selectFrom('sales_invoices')
      .select('id')
      .where('sales_order_id', '=', id)
      .where('status', '=', 'posted')
      .executeTakeFirst();
    return {
      id,
      number: order.soNumber,
      externalRef: meta.external_ref,
      status: order.status,
      invoiced: !!invoiced,
      total: { amountMinorUnits: order.totalAmount.toMinorUnits().toString(), currency: order.totalAmount.currency },
      updatedAt: meta.updated_at,
    };
  }
}
