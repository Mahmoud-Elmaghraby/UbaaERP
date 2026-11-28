import { Inject, Injectable } from '@nestjs/common';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import { CUSTOMER_REPOSITORY, type CustomerRepository } from '../ports/customer.repository';
import type { Customer, CreateCustomerInput, UpdateCustomerInput } from '../../domain/customer.entity';
import { BusinessRuleError, isPostgresForeignKeyViolation, isPostgresUniqueViolation } from '../errors';
import { duplicateEntity, entityNotFound } from '../../../../shared/errors/entity-errors';

@Injectable()
export class CustomersService {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly repository: CustomerRepository,
    private readonly numbering: NumberingSequencesService,
  ) {}

  /** The walk-in customer, if the tenant has one. */
  walkIn(db: Kysely<TenantDatabase>): Promise<Customer | null> {
    return this.repository.findSystemDefault(db);
  }

  /** One page of the customers (gap #59), filtered and scoped in SQL. */
  page(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Customer & { salesRepName: string | null }>> {
    return this.repository.listPage(db, filters, scope, page);
  }

  list(db: Kysely<TenantDatabase>): Promise<Customer[]> {
    return this.repository.list(db);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<Customer> {
    const customer = await this.repository.findById(db, id);
    if (!customer) throw entityNotFound('CUSTOMER', id);
    return customer;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateCustomerInput): Promise<Customer> {
    // An empty code takes the next 'customer' number (Settings › Numbering).
    const code =
      input.code?.trim() ||
      (await this.numbering.allocateCode(db, 'customer', async (candidate) =>
        Boolean(await db.selectFrom('customers').select('id').where('code', '=', candidate).executeTakeFirst()),
      ));
    try {
      return await this.repository.create(db, { ...input, code });
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw duplicateEntity('CUSTOMER', 'code', input.code);
      }
      if (isPriceListViolation(err) && input.priceListId) throw entityNotFound('PRICE_LIST', input.priceListId);
      if (isSalesRepViolation(err) && input.salesRepId) throw entityNotFound('SALES_REP', input.salesRepId);
      if (isCustomerGroupViolation(err) && input.customerGroupId) throw entityNotFound('CUSTOMER_GROUP', input.customerGroupId);
      throw err;
    }
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateCustomerInput): Promise<Customer> {
    try {
      const updated = await this.repository.update(db, id, input);
      if (!updated) throw entityNotFound('CUSTOMER', id);
      return updated;
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw duplicateEntity('CUSTOMER', 'code', input.code);
      }
      if (isPriceListViolation(err) && input.priceListId) throw entityNotFound('PRICE_LIST', input.priceListId);
      if (isSalesRepViolation(err) && input.salesRepId) throw entityNotFound('SALES_REP', input.salesRepId);
      if (isCustomerGroupViolation(err) && input.customerGroupId) throw entityNotFound('CUSTOMER_GROUP', input.customerGroupId);
      throw err;
    }
  }

  /** The system-default Walk-in Customer (POS feature Stage 2) can never be deleted — see its own field comment on Customer. */
  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const existing = await this.getById(db, id);
    if (existing.isSystemDefault) {
      throw new BusinessRuleError(
        `Customer "${existing.name}" is the system-default Walk-in Customer and cannot be deleted.`,
        { code: 'CUSTOMER.CANNOT_DELETE_SYSTEM_DEFAULT', params: { name: existing.name } },
      );
    }
    const deleted = await this.repository.delete(db, id);
    if (!deleted) throw entityNotFound('CUSTOMER', id);
  }
}

/** The customer's group FK (migration 0135). */
function isCustomerGroupViolation(err: unknown): boolean {
  return (
    isPostgresForeignKeyViolation(err) &&
    String((err as { constraint?: unknown }).constraint ?? '').includes('customer_group')
  );
}

/** The customer's default sales rep FK (migration 0110). */
function isSalesRepViolation(err: unknown): boolean {
  return (
    isPostgresForeignKeyViolation(err) &&
    String((err as { constraint?: unknown }).constraint ?? '').includes('sales_rep')
  );
}

/** The customer's price list FK (migration 0102) — told apart from the withholding-rule FK by its constraint name. */
function isPriceListViolation(err: unknown): boolean {
  return (
    isPostgresForeignKeyViolation(err) &&
    String((err as { constraint?: unknown }).constraint ?? '').includes('price_list')
  );
}
