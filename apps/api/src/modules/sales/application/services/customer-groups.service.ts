import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { CustomerGroupDto, SaveCustomerGroupDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { ConflictError, isPostgresForeignKeyViolation, isPostgresUniqueViolation } from '../../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../../shared/errors/entity-errors';
import { assertPostableAccountOfType } from '../../../../shared/accounting-mappings/accounting-mapping-guard';

/**
 * Customer groups (migration 0135) — a plain lookup (CLAUDE.md §2.1). A group with its own
 * receivable account makes Accounting post its customers' invoices, receipts and refunds there
 * instead of the default receivables account. The account must take postings and be an asset.
 */
@Injectable()
export class CustomerGroupsService {
  async list(db: Kysely<TenantDatabase>): Promise<CustomerGroupDto[]> {
    const rows = await this.base(db).orderBy('g.is_active', 'desc').orderBy('g.name').execute();
    return rows.map(toDto);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<CustomerGroupDto> {
    const row = await this.base(db).where('g.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('CUSTOMER_GROUP', id);
    return toDto(row);
  }

  async save(db: Kysely<TenantDatabase>, id: string | null, input: SaveCustomerGroupDto): Promise<CustomerGroupDto> {
    const current = id ? await this.getById(db, id) : null;
    const accountId = input.receivableAccountId ?? null;
    if (accountId && accountId !== current?.receivableAccountId) {
      await assertPostableAccountOfType(db, accountId, ['asset'], 'حساب العملاء (مدينون)');
    }
    const values = { name: input.name, receivable_account_id: accountId, is_active: input.isActive ?? true };
    const groupId = id ?? randomUUID();
    try {
      if (id) {
        await db.updateTable('customer_groups').set({ ...values, updated_at: new Date() }).where('id', '=', id).execute();
      } else {
        await db.insertInto('customer_groups').values({ id: groupId, ...values }).execute();
      }
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('CUSTOMER_GROUP', 'name', input.name);
      throw err;
    }
    return this.getById(db, groupId);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    try {
      const result = await db.deleteFrom('customer_groups').where('id', '=', id).executeTakeFirst();
      if (!result.numDeletedRows) throw entityNotFound('CUSTOMER_GROUP', id);
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new ConflictError(`Customer group "${id}" still has customers.`, { code: 'CUSTOMER_GROUP.IN_USE' });
      }
      throw err;
    }
  }

  private base(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('customer_groups as g')
      .leftJoin('chart_of_accounts as a', 'a.id', 'g.receivable_account_id')
      .select(['g.id', 'g.name', 'g.receivable_account_id', 'g.is_active', 'a.code as account_code', 'a.name as account_name'])
      .select((eb) =>
        eb
          .selectFrom('customers as c')
          .whereRef('c.customer_group_id', '=', 'g.id')
          .select((inner) => inner.fn.countAll<string>().as('n'))
          .as('customer_count'),
      );
  }
}

function toDto(row: {
  id: string;
  name: string;
  receivable_account_id: string | null;
  is_active: boolean;
  account_code: string | null;
  account_name: string | null;
  customer_count: string | number | bigint | null;
}): CustomerGroupDto {
  return {
    id: row.id,
    name: row.name,
    receivableAccountId: row.receivable_account_id,
    receivableAccountName: row.account_code ? `${row.account_code} — ${row.account_name ?? ''}` : null,
    isActive: row.is_active,
    customerCount: Number(row.customer_count ?? 0),
  };
}
