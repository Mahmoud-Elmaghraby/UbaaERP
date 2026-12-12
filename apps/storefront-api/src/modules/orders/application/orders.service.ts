import { Injectable } from '@nestjs/common';
import type { SfOpenInvoiceDto, SfOrderDto, SfOrdersPageDto, SfOrdersPageQuery, SfPlaceOrderInput, SfQuoteDto, SfSuggestedBasketDto } from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import { sql, type Kysely } from 'kysely';
import type { StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import { AppError, isUniqueViolation } from '../../../shared/errors/app-error';
import type { AuthenticatedCustomer } from '../../../shared/tenancy/request-context';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { CatalogReadService, toMoneyDto } from '../../catalog/application/catalog-read.service';
import { CheckoutRulesService } from '../../catalog/application/checkout-rules.service';
import { nextCursor, offsetFromCursor } from '../../catalog/domain/catalog-search';
import { toOpenInvoiceDto } from '../../account/application/account.service';
import { ConnectorRegistry } from '../../connectors/connector-registry';
import { ordersInWindow, suggestBasket, type PastOrderLine } from '../domain/suggested-basket';

type Db = Kysely<StorefrontTenantDatabase>;

/** The cart breaks the shop's minimum-order or credit rule (thrown inside the order's transaction to roll it back). */
class CheckoutBlocked extends Error {}

/**
 * Placing and reading the customer's own orders (plan §2.4, §5). Placing re-prices the cart from the cache (the app
 * never sets a price), and commits the order, its lines and its first history row in one transaction with
 * push_state = pending; the push worker takes it to the source from there. One order per (customer, Idempotency-Key).
 * Every read is filtered by the token's customer id.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly connections: StorefrontConnectionManager,
    private readonly catalog: CatalogReadService,
    private readonly checkout: CheckoutRulesService,
    private readonly connectors: ConnectorRegistry,
  ) {}

  async place(tenant: ResolvedTenant, customer: AuthenticatedCustomer, idempotencyKey: string, input: SfPlaceOrderInput): Promise<{ order: SfOrderDto; replayed: boolean }> {
    const db = this.connections.getClient(tenant.schemaName);
    const existing = await this.findByKey(db, customer.id, idempotencyKey);
    if (existing) return { order: await this.get(tenant, customer, existing), replayed: true };

    const branch = await db.selectFrom('branches').select('active').where('id', '=', customer.defaultBranchId).executeTakeFirst();
    if (!branch?.active) throw new AppError(409, 'branch_unavailable');

    const pricing = await this.catalog.priceCart(tenant, customer, input.lines);
    if (pricing.unavailable.length > 0 || !pricing.total) {
      throw new AppError(409, 'cart_changed', { quote: await this.catalog.quote(tenant, customer, { lines: input.lines }) });
    }
    const total = pricing.total;
    // Read before the transaction (an HTTP call); null = the source is down: the order goes as a draft and the staff's
    // credit check at confirm decides.
    const context = await this.checkout.customerContext(tenant, customer);

    try {
      const orderId = await db.transaction().execute(async (trx) => {
        if (context) {
          // Two submits at once must both count against the limit: the second waits for the first to commit.
          await trx.selectFrom('customers').select('id').where('id', '=', customer.id).forUpdate().executeTakeFirst();
          const rules = await this.checkout.evaluate(trx, customer, context, total);
          if (rules.checks.blocked) throw new CheckoutBlocked();
        }
        const { rows } = await sql<{ n: string }>`SELECT nextval('order_number_seq')::text AS n`.execute(trx);
        const order = await trx
          .insertInto('orders')
          .values({
            number: `SF-${rows[0].n.padStart(6, '0')}`,
            customer_id: customer.id,
            branch_id: customer.defaultBranchId,
            idempotency_key: idempotencyKey,
            status: 'submitted',
            total_minor: total.toMinorUnits().toString(),
            currency: total.currency,
            notes: input.notes,
            source_order_id: null,
            source_order_number: null,
            last_push_error: null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await trx
          .insertInto('order_lines')
          .values(
            pricing.lines.map((l, i) => ({
              order_id: order.id,
              line_no: i + 1,
              item_id: l.itemId,
              variant_id: l.variantId,
              unit_id: l.unitId,
              item_name: l.itemName,
              unit_name: l.unitName,
              quantity: l.quantity,
              unit_price_minor: l.unitPrice.toMinorUnits().toString(),
              line_total_minor: l.lineTotal.toMinorUnits().toString(),
              note: l.note,
            })),
          )
          .execute();
        await trx.insertInto('order_status_history').values({ order_id: order.id, from_status: null, to_status: 'submitted', origin: 'customer', note: null }).execute();
        return order.id;
      });
      return { order: await this.get(tenant, customer, orderId), replayed: false };
    } catch (err) {
      if (err instanceof CheckoutBlocked) {
        throw new AppError(409, 'checkout_blocked', { quote: await this.catalog.quote(tenant, customer, { lines: input.lines }) });
      }
      // The same key sent twice at once: the other request won; answer with its order.
      if (isUniqueViolation(err, 'orders_idempotency_uq')) {
        const winner = await this.findByKey(db, customer.id, idempotencyKey);
        if (winner) return { order: await this.get(tenant, customer, winner), replayed: true };
      }
      throw err;
    }
  }

  /** The customer's own orders, newest first, a page at a time. */
  async list(tenant: ResolvedTenant, customer: AuthenticatedCustomer, query: SfOrdersPageQuery): Promise<SfOrdersPageDto> {
    const offset = offsetFromCursor(query.cursor);
    const rows = await this.connections
      .getClient(tenant.schemaName)
      .selectFrom('orders as o')
      .leftJoin('order_lines as l', 'l.order_id', 'o.id')
      .select(['o.id', 'o.number', 'o.status', 'o.total_minor', 'o.currency', 'o.created_at'])
      .select((eb) => eb.fn.count<string>('l.id').as('item_count'))
      .where('o.customer_id', '=', customer.id)
      .groupBy('o.id')
      .orderBy('o.created_at', 'desc')
      .orderBy('o.id', 'desc')
      .limit(query.limit + 1)
      .offset(offset)
      .execute();
    const orders = rows.slice(0, query.limit).map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      total: toMoneyDto(Money.fromMinorUnits(BigInt(r.total_minor), r.currency.trim())),
      itemCount: Number(r.item_count),
      createdAt: r.created_at,
    }));
    return { orders, nextCursor: nextCursor(offset, query.limit, rows.length) };
  }

  /** Another customer's order id is simply not found. */
  /** The order's invoices, read live from the source (tier A4); none before it reaches the source or is invoiced. */
  async invoices(tenant: ResolvedTenant, customer: AuthenticatedCustomer, orderId: string): Promise<SfOpenInvoiceDto[]> {
    const db = this.connections.getClient(tenant.schemaName);
    const o = await db.selectFrom('orders').select('source_order_id').where('id', '=', orderId).where('customer_id', '=', customer.id).executeTakeFirst();
    if (!o) throw new AppError(404, 'order_not_found');
    if (!o.source_order_id) return [];
    const rows = await (await this.connectors.forTenant(tenant)).listOrderInvoices(o.source_order_id);
    return rows.map(toOpenInvoiceDto);
  }

  async get(tenant: ResolvedTenant, customer: AuthenticatedCustomer, orderId: string): Promise<SfOrderDto> {
    const db = this.connections.getClient(tenant.schemaName);
    const o = await db.selectFrom('orders').selectAll().where('id', '=', orderId).where('customer_id', '=', customer.id).executeTakeFirst();
    if (!o) throw new AppError(404, 'order_not_found');
    const currency = o.currency.trim();
    const lines = await db.selectFrom('order_lines').selectAll().where('order_id', '=', o.id).orderBy('line_no').execute();
    const history = await db.selectFrom('order_status_history').select(['to_status', 'at']).where('order_id', '=', o.id).orderBy('at').execute();
    const money = (minor: string) => toMoneyDto(Money.fromMinorUnits(BigInt(minor), currency));
    return {
      id: o.id,
      number: o.number,
      status: o.status,
      total: money(o.total_minor),
      itemCount: lines.length,
      createdAt: o.created_at,
      notes: o.notes,
      sourceOrderNumber: o.source_order_number,
      lines: lines.map((l) => ({
        itemId: l.item_id,
        variantId: l.variant_id,
        unitId: l.unit_id,
        name: l.item_name,
        unitName: l.unit_name,
        quantity: l.quantity,
        unitPrice: money(l.unit_price_minor),
        lineTotal: money(l.line_total_minor),
        note: l.note,
      })),
      history: history.map((h) => ({ status: h.to_status, at: h.at })),
    };
  }

  /** The same lines as a past order, priced as of now. */
  async reorder(tenant: ResolvedTenant, customer: AuthenticatedCustomer, orderId: string): Promise<SfQuoteDto> {
    const order = await this.get(tenant, customer, orderId);
    return this.catalog.quote(tenant, customer, {
      lines: order.lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, unitId: l.unitId, quantity: l.quantity, note: l.note })),
    });
  }

  /**
   * "Your usual order" (tier A5): built from the customer's own past orders (cancelled and rejected ones left out),
   * priced now. Lines they can no longer buy (gone, hidden, no price) are dropped.
   */
  async suggested(tenant: ResolvedTenant, customer: AuthenticatedCustomer, now = new Date()): Promise<SfSuggestedBasketDto> {
    const db = this.connections.getClient(tenant.schemaName);
    const orders = await db
      .selectFrom('orders')
      .select(['id', 'created_at'])
      .where('customer_id', '=', customer.id)
      .where('status', 'not in', ['cancelled', 'rejected'])
      .orderBy('created_at', 'desc')
      .limit(50)
      .execute();
    const window = ordersInWindow(orders.map((o) => ({ id: o.id, at: o.created_at, lines: [] as PastOrderLine[] })), now);
    if (window.length === 0) return { basedOnOrders: 0, lines: [] };
    const lines = await db
      .selectFrom('order_lines')
      .select(['order_id', 'item_id', 'variant_id', 'unit_id', 'quantity'])
      .where('order_id', 'in', window.map((o) => o.id))
      .execute();
    for (const l of lines) {
      window.find((o) => o.id === l.order_id)?.lines.push({ itemId: l.item_id, variantId: l.variant_id, unitId: l.unit_id, quantity: l.quantity });
    }
    const suggestion = suggestBasket(window, now);
    if (suggestion.lines.length === 0) return { basedOnOrders: suggestion.basedOnOrders, lines: [] };

    const pricing = await this.catalog.priceCart(tenant, customer, suggestion.lines.map((l) => ({ ...l, note: null })));
    const priced = new Map(pricing.lines.map((p) => [`${p.variantId}|${p.unitId}`, p]));
    return {
      basedOnOrders: suggestion.basedOnOrders,
      lines: suggestion.lines.flatMap((s) => {
        const p = priced.get(`${s.variantId}|${s.unitId}`);
        if (!p) return [];
        return [
          {
            itemId: s.itemId,
            variantId: s.variantId,
            unitId: s.unitId,
            name: p.itemName,
            unitName: p.unitName,
            quantity: s.quantity,
            unitPrice: toMoneyDto(p.unitPrice),
            lineTotal: toMoneyDto(p.lineTotal),
            note: null,
            timesOrdered: s.timesOrdered,
            lastOrderedAt: s.lastOrderedAt,
            everyDays: s.everyDays,
            due: s.due,
          },
        ];
      }),
    };
  }

  private async findByKey(db: Db, customerId: string, key: string): Promise<string | undefined> {
    const row = await db.selectFrom('orders').select('id').where('customer_id', '=', customerId).where('idempotency_key', '=', key).executeTakeFirst();
    return row?.id;
  }
}
