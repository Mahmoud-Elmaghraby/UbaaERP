import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { CustomersTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { CustomerRepository } from '../../application/ports/customer.repository';
import type { Customer, CreateCustomerInput, UpdateCustomerInput, CustomerType } from '../../domain/customer.entity';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

/**
 * Customers as a server-paged list (gap #59): by name, tabs active / inactive, search by name, code, phone or tax
 * number; a rep limited to their own records sees their customers. Customers are shared master data — no branch.
 */
const LIST: DocumentListSpec = {
  from: 'customers d LEFT JOIN sales_reps rep ON rep.id = d.sales_rep_id',
  extraColumns: 'rep.name AS sales_rep_name',
  dateExpr: 'd.created_at::date',
  branchColumn: null,
  docRepColumn: null,
  customerRepColumn: 'd.sales_rep_id',
  partyColumn: 'd.id',
  searchColumns: ['d.name', 'd.code', 'd.phone', 'd.contact_person', 'd.tax_number'],
  statusExpr: "CASE WHEN d.is_active THEN 'active' ELSE 'inactive' END",
  orderBy: 'd.name, d.id',
};

function toDomain(row: Selectable<CustomersTable>): Customer {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    customerType: row.customer_type as CustomerType,
    contactPerson: row.contact_person,
    email: row.email,
    phone: row.phone,
    address: row.address,
    taxNumber: row.tax_number,
    withholdingTaxRuleId: row.withholding_tax_rule_id,
    defaultCurrency: row.default_currency,
    paymentTermsDays: row.payment_terms_days,
    notes: row.notes,
    isActive: row.is_active,
    isSystemDefault: row.is_system_default,
    priceListId: row.price_list_id,
    salesRepId: row.sales_rep_id,
    customerGroupId: row.customer_group_id ?? null,
    creditLimitMinor: row.credit_limit_amount === null ? null : BigInt(row.credit_limit_amount),
    minimumOrderMinor: row.minimum_order_amount === null ? null : BigInt(row.minimum_order_amount),
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyCustomerRepository implements CustomerRepository {
  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Customer & { salesRepName: string | null }>> {
    const result = await pageDocuments<Selectable<CustomersTable> & { sales_rep_name: string | null }>(db, LIST, filters, scope, page);
    return { ...result, rows: result.rows.map((row) => ({ ...toDomain(row), salesRepName: row.sales_rep_name })) };
  }

  async list(db: Kysely<TenantDatabase>): Promise<Customer[]> {
    const rows = await db.selectFrom('customers').selectAll().orderBy('name').execute();
    return rows.map(toDomain);
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<Customer | null> {
    const row = await db.selectFrom('customers').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async findSystemDefault(db: Kysely<TenantDatabase>): Promise<Customer | null> {
    const row = await db.selectFrom('customers').selectAll().where('is_system_default', '=', true).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateCustomerInput & { code: string }): Promise<Customer> {
    const row = await db
      .insertInto('customers')
      .values({
        id: randomUUID(),
        name: input.name,
        code: input.code,
        customer_type: input.customerType ?? 'business',
        contact_person: input.contactPerson ?? null,
        email: input.email ?? null,
        phone: input.phone ?? null,
        address: input.address ?? null,
        tax_number: input.taxNumber ?? null,
        withholding_tax_rule_id: input.withholdingTaxRuleId ?? null,
        default_currency: input.defaultCurrency,
        payment_terms_days: input.paymentTermsDays ?? null,
        notes: input.notes ?? null,
        is_active: input.isActive ?? true,
        is_system_default: false,
        price_list_id: input.priceListId ?? null,
        sales_rep_id: input.salesRepId ?? null,
        customer_group_id: input.customerGroupId ?? null,
        credit_limit_amount: input.creditLimitMinor == null ? null : input.creditLimitMinor.toString(),
        minimum_order_amount: input.minimumOrderMinor == null ? null : input.minimumOrderMinor.toString(),
        custom_fields: JSON.stringify(input.customFields ?? {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateCustomerInput): Promise<Customer | null> {
    const row = await db
      .updateTable('customers')
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.customerType !== undefined ? { customer_type: input.customerType } : {}),
        ...(input.contactPerson !== undefined ? { contact_person: input.contactPerson } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.taxNumber !== undefined ? { tax_number: input.taxNumber } : {}),
        ...(input.withholdingTaxRuleId !== undefined ? { withholding_tax_rule_id: input.withholdingTaxRuleId } : {}),
        ...(input.defaultCurrency !== undefined ? { default_currency: input.defaultCurrency } : {}),
        ...(input.paymentTermsDays !== undefined ? { payment_terms_days: input.paymentTermsDays } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
        ...(input.priceListId !== undefined ? { price_list_id: input.priceListId } : {}),
        ...(input.salesRepId !== undefined ? { sales_rep_id: input.salesRepId } : {}),
        ...(input.customerGroupId !== undefined ? { customer_group_id: input.customerGroupId } : {}),
        ...(input.creditLimitMinor !== undefined
          ? { credit_limit_amount: input.creditLimitMinor === null ? null : input.creditLimitMinor.toString() }
          : {}),
        ...(input.minimumOrderMinor !== undefined
          ? { minimum_order_amount: input.minimumOrderMinor === null ? null : input.minimumOrderMinor.toString() }
          : {}),
        ...(input.customFields !== undefined ? { custom_fields: JSON.stringify(input.customFields) } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('customers').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
