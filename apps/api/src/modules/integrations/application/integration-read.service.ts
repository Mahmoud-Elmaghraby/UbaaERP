import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type {
  IntegrationBranchDto,
  IntegrationCatalogPageDto,
  IntegrationCustomerContextDto,
  IntegrationCustomerSearchQuery,
  IntegrationCustomerSummaryDto,
  IntegrationDeltaQuery,
  IntegrationOpenInvoiceDto,
  IntegrationPricePageDto,
  IntegrationProductDto,
  IntegrationStatementDto,
  IntegrationStatementQuery,
  PrintResponseDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { getPartyStatement } from '../../../shared/statements/party-statements';
import { ProductImagesService } from '../../inventory/application/services/product-images.service';
import { SalePricingService } from '../../sales/application/services/sale-pricing.service';
import { SalesRegisterService } from '../../sales/application/services/sales-register.service';
import { CustomerLedgerSource } from '../../sales/infrastructure/statements/customer-ledger.source';
import { CustomerCreditService } from '../../sales/application/services/customer-credit.service';
import { AppSettingsRepository } from '../../../shared/app-settings/app-settings.repository';
import { PrintService } from '../../../shared/printing/print.service';

const money = (minor: bigint | string, currency: string) => ({ amountMinorUnits: minor.toString(), currency });

type InvoiceRegisterRow = Awaited<ReturnType<SalesRegisterService['invoices']>>[number];
const toInvoiceDto = (row: InvoiceRegisterRow): IntegrationOpenInvoiceDto => ({
  id: row.id,
  number: row.invoiceNumber,
  invoiceDate: row.invoiceDate,
  dueDate: row.dueDate,
  total: money(row.totalMinorUnits, row.currency),
  outstanding: money(row.outstandingMinorUnits, row.currency),
  overdueDays: row.overdueDays,
});

/** Opaque page cursor: the last id of the previous page. */
function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}
function decodeCursor(cursor: string | undefined): string | null {
  if (!cursor) return null;
  const id = Buffer.from(cursor, 'base64url').toString('utf8');
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

/**
 * The read side of `/integration/v1` (storefront plan §4.3). Read-only: it goes through other modules' public
 * services (sales pricing, the customer ledger, the invoice register, product images) and plain tenant reads; it
 * never changes anything and never calls Accounting (CLAUDE.md §2.6).
 */
@Injectable()
export class IntegrationReadService {
  constructor(
    private readonly pricing: SalePricingService,
    private readonly ledger: CustomerLedgerSource,
    private readonly register: SalesRegisterService,
    private readonly images: ProductImagesService,
    private readonly credit: CustomerCreditService,
    private readonly settings: AppSettingsRepository,
    private readonly print: PrintService,
  ) {}

  /**
   * Products changed at or after `updatedSince` (the product, one of its variants or units), paged by product id.
   * Categories come whole on the first page only (they are few).
   */
  async catalog(db: Kysely<TenantDatabase>, query: IntegrationDeltaQuery): Promise<IntegrationCatalogPageDto> {
    const since = query.updatedSince ?? null;
    const after = decodeCursor(query.cursor);
    let products = db
      .selectFrom('products')
      .innerJoin('units_of_measure', 'units_of_measure.id', 'products.unit_of_measure_id')
      .select([
        'products.id',
        'products.name',
        'products.description',
        'products.category_id',
        'products.is_active',
        'products.sale_price_amount',
        'products.sale_price_currency',
        'products.unit_of_measure_id',
        'units_of_measure.name as unit_name',
        sql<Date>`GREATEST(products.updated_at,
          COALESCE((SELECT max(v.updated_at) FROM product_variants v WHERE v.product_id = products.id), products.updated_at),
          COALESCE((SELECT max(u.updated_at) FROM product_units u WHERE u.product_id = products.id), products.updated_at))`.as('changed_at'),
      ])
      // Services are not ordered from a catalogue.
      .where('products.item_type', '=', 'stock')
      .orderBy('products.id')
      .limit(query.limit + 1);
    if (after) products = products.where('products.id', '>', after);
    if (since) {
      products = products.where((eb) =>
        eb.or([
          eb('products.updated_at', '>=', since),
          eb.exists(eb.selectFrom('product_variants as v').select('v.id').whereRef('v.product_id', '=', 'products.id').where('v.updated_at', '>=', since)),
          eb.exists(eb.selectFrom('product_units as u').select('u.id').whereRef('u.product_id', '=', 'products.id').where('u.updated_at', '>=', since)),
        ]),
      );
    }
    const rows = await products.execute();
    const page = rows.slice(0, query.limit);
    const ids = page.map((row) => row.id);

    const [variants, units, imageUrls] = await Promise.all([
      ids.length === 0
        ? []
        : db
            .selectFrom('product_variants')
            .select(['id', 'product_id', 'sku', 'barcode', 'attribute_values', 'is_active'])
            .where('product_id', 'in', ids)
            .orderBy('sku')
            .execute(),
      ids.length === 0
        ? []
        : db
            .selectFrom('product_units')
            .innerJoin('units_of_measure', 'units_of_measure.id', 'product_units.unit_of_measure_id')
            .select(['product_units.product_id', 'product_units.unit_of_measure_id', 'product_units.factor', 'product_units.is_default_sale', 'units_of_measure.name'])
            .where('product_units.product_id', 'in', ids)
            .orderBy('product_units.factor')
            .execute(),
      ids.length === 0 ? new Map<string, string>() : this.images.primaryThumbnailUrls(db, ids),
    ]);

    const productDtos: IntegrationProductDto[] = page.map((row) => {
      const ownUnits = units.filter((unit) => unit.product_id === row.id);
      const anyDefault = ownUnits.some((unit) => unit.is_default_sale);
      return {
        id: row.id,
        categoryId: row.category_id,
        name: row.name,
        description: row.description,
        imageUrl: imageUrls.get(row.id) ?? null,
        active: row.is_active,
        defaultPrice: row.sale_price_amount !== null && row.sale_price_currency ? money(row.sale_price_amount, row.sale_price_currency) : null,
        units: [
          { unitOfMeasureId: null, name: row.unit_name, factor: 1, isDefaultSaleUnit: !anyDefault },
          ...ownUnits.map((unit) => ({
            unitOfMeasureId: unit.unit_of_measure_id,
            name: unit.name,
            factor: Number(unit.factor),
            isDefaultSaleUnit: unit.is_default_sale,
          })),
        ],
        variants: variants
          .filter((variant) => variant.product_id === row.id)
          .map((variant) => {
            const attributes = Object.fromEntries(
              Object.entries((variant.attribute_values ?? {}) as Record<string, unknown>)
                .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
                .map(([key, value]) => [key, String(value)]),
            );
            const options = Object.values(attributes);
            return {
              id: variant.id,
              name: options.length > 0 ? `${row.name} — ${options.join(' / ')}` : row.name,
              sku: variant.sku,
              barcode: variant.barcode,
              attributes,
              active: variant.is_active && row.is_active,
            };
          }),
        updatedAt: row.changed_at,
      };
    });

    let categories: IntegrationCatalogPageDto['categories'] = [];
    if (!after) {
      let categoryQuery = db.selectFrom('product_categories').select(['id', 'parent_id', 'name', 'is_active', 'updated_at']).orderBy('name');
      if (since) categoryQuery = categoryQuery.where('updated_at', '>=', since);
      categories = (await categoryQuery.execute()).map((row) => ({
        id: row.id,
        parentId: row.parent_id,
        name: row.name,
        active: row.is_active,
        updatedAt: row.updated_at,
      }));
    }

    return {
      categories,
      products: productDtos,
      nextCursor: rows.length > query.limit ? encodeCursor(page[page.length - 1]!.id) : null,
    };
  }

  /**
   * Every variant × unit priced by the ERP's own rules at the base quantity (one unit), for a sale price list or the
   * tenant's normal prices (`priceListId` null). Variants without a price are left out.
   */
  async prices(db: Kysely<TenantDatabase>, priceListId: string | null, query: Pick<IntegrationDeltaQuery, 'cursor' | 'limit'>): Promise<IntegrationPricePageDto> {
    const { pricer, currency } = await this.pricing.forPriceList(db, priceListId);
    const after = decodeCursor(query.cursor);
    let idQuery = db
      .selectFrom('product_variants')
      .innerJoin('products', 'products.id', 'product_variants.product_id')
      .select('product_variants.id')
      .where('products.item_type', '=', 'stock')
      .orderBy('product_variants.id')
      .limit(query.limit + 1);
    if (after) idQuery = idQuery.where('product_variants.id', '>', after);
    const ids = (await idQuery.execute()).map((row) => row.id);
    const page = ids.slice(0, query.limit);
    const variants = await this.pricing.loadVariants(db, page);

    const prices: IntegrationPricePageDto['prices'] = [];
    for (const id of page) {
      const variant = variants.get(id);
      if (!variant) continue;
      for (const unitId of [null, ...variant.units.map((unit) => unit.unitOfMeasureId)]) {
        const minor = pricer(variant, unitId, '1');
        if (minor !== null) prices.push({ productVariantId: id, unitOfMeasureId: unitId, price: money(minor, currency) });
      }
    }
    return {
      priceListId,
      currency,
      prices,
      nextCursor: ids.length > query.limit ? encodeCursor(page[page.length - 1]!) : null,
    };
  }

  async branches(db: Kysely<TenantDatabase>): Promise<IntegrationBranchDto[]> {
    const rows = await db.selectFrom('branches').select(['id', 'name', 'is_active']).orderBy('is_main', 'desc').orderBy('name').execute();
    return rows.map((row) => ({ id: row.id, name: row.name, active: row.is_active }));
  }

  /** Active customers whose name, code or phone contains the text (the walk-in customer is never one). */
  async searchCustomers(db: Kysely<TenantDatabase>, query: IntegrationCustomerSearchQuery): Promise<IntegrationCustomerSummaryDto[]> {
    const needle = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await db
      .selectFrom('customers')
      .select(['id', 'name', 'phone'])
      .where('is_active', '=', true)
      .where('is_system_default', '=', false)
      .where((eb) => eb.or([eb('name', 'ilike', needle), eb('code', 'ilike', needle), eb('phone', 'ilike', needle)]))
      .orderBy('name')
      .limit(query.limit)
      .execute();
    // Customers have no home branch in the ERP: the storefront picks the branch per account.
    return rows.map((row) => ({ id: row.id, name: row.name, phone: row.phone, branchId: null }));
  }

  /** Price list, credit limit and rules, minimum order and what the customer owes now, in the customer's currency. */
  async customerContext(db: Kysely<TenantDatabase>, customerId: string): Promise<IntegrationCustomerContextDto> {
    const customer = await db
      .selectFrom('customers')
      .select(['id', 'name', 'price_list_id', 'credit_limit_amount', 'minimum_order_amount', 'default_currency', 'is_active'])
      .where('id', '=', customerId)
      .where('is_system_default', '=', false)
      .executeTakeFirst();
    if (!customer) throw entityNotFound('CUSTOMER', customerId);
    const currency = customer.default_currency;
    const entries = await this.ledger.listEntries(db, customerId);
    const balance = entries.filter((entry) => entry.currency === currency).reduce((sum, entry) => sum + entry.amountMinor, 0n);
    const check = await this.credit.check(db, customerId, null, false);
    return {
      customerId: customer.id,
      name: customer.name,
      priceListId: customer.price_list_id,
      creditLimit: customer.credit_limit_amount === null ? null : money(customer.credit_limit_amount, currency),
      balance: money(balance, currency),
      minimumOrder: await this.minimumOrder(db, customer.minimum_order_amount, currency),
      credit: {
        mode: check.mode,
        committed: money(check.pendingOrdersMinor + check.chequesInHandMinor, currency),
        overdueMode: check.overdueMode,
        overdueCount: check.overdue.count,
        overdueAmount: money(check.overdue.amountMinor, currency),
      },
      active: customer.is_active,
    };
  }

  /** The customer's own minimum, else the shop default — which is in the company currency, so only for those customers. */
  private async minimumOrder(db: Kysely<TenantDatabase>, ownMinor: string | null, currency: string) {
    if (ownMinor !== null) return money(ownMinor, currency);
    const shopDefault = await this.settings.get(db, 'sales.storefrontMinimumOrder');
    if (shopDefault === null) return null;
    const company = await db.selectFrom('tenant_settings').select('currency_code').executeTakeFirst();
    if ((company?.currency_code ?? 'EGP') !== currency) return null;
    return money(BigInt(Math.round(shopDefault * 100)), currency);
  }

  statement(db: Kysely<TenantDatabase>, customerId: string, query: IntegrationStatementQuery): Promise<IntegrationStatementDto> {
    return getPartyStatement(db, this.ledger, customerId, query);
  }

  /** The posted invoices of one sales order (a storefront order's invoice, tier A4), oldest first. */
  async orderInvoices(db: Kysely<TenantDatabase>, salesOrderId: string): Promise<IntegrationOpenInvoiceDto[]> {
    const order = await db.selectFrom('sales_orders').select('id').where('id', '=', salesOrderId).executeTakeFirst();
    if (!order) throw entityNotFound('SALES_ORDER', salesOrderId);
    const rows = await this.register.invoices(db, { salesOrderIds: [salesOrderId], status: 'posted', sort: 'oldest' });
    return rows.map(toInvoiceDto);
  }

  /**
   * A posted invoice's print data — the same document staff print and the WhatsApp share link shows — only when it
   * belongs to this customer; anything else answers not found, so a storefront can't read another customer's invoice.
   */
  async customerInvoicePrint(db: Kysely<TenantDatabase>, customerId: string, invoiceId: string): Promise<PrintResponseDto> {
    const owned = await db
      .selectFrom('sales_invoices as i')
      .innerJoin('sales_orders as o', 'o.id', 'i.sales_order_id')
      .select('i.id')
      .where('i.id', '=', invoiceId)
      .where('i.status', '=', 'posted')
      .where('o.customer_id', '=', customerId)
      .executeTakeFirst();
    if (!owned) throw entityNotFound('SALES_INVOICE', invoiceId);
    return this.print.renderAuthorized(db, 'sales_invoice', invoiceId);
  }

  async openInvoices(db: Kysely<TenantDatabase>, customerId: string): Promise<IntegrationOpenInvoiceDto[]> {
    const exists = await db.selectFrom('customers').select('id').where('id', '=', customerId).executeTakeFirst();
    if (!exists) throw entityNotFound('CUSTOMER', customerId);
    const rows = await this.register.invoices(db, { customerId, openOnly: true });
    return rows.map(toInvoiceDto);
  }
}
