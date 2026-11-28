import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { QuotationsTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  QuotationRepository,
  CreateQuotationRow,
  UpdateQuotationRow,
} from '../../application/ports/quotation.repository';
import type { Quotation, QuotationStatus } from '../../domain/quotation.entity';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';
import { pageDocuments, type DocumentListSpec, type DocumentPage, type DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

const LIST: DocumentListSpec = {
  from: 'quotations d JOIN customers c ON c.id = d.customer_id',
  extraColumns: 'c.name AS party_name',
  dateExpr: 'd.created_at::date',
  branchColumn: 'd.branch_id',
  docRepColumn: null,
  customerRepColumn: 'c.sales_rep_id',
  partyColumn: 'd.customer_id',
  searchColumns: ['d.quotation_number', 'c.name'],
};

function toDomain(row: Selectable<QuotationsTable>): Quotation {
  return {
    id: row.id,
    branchId: row.branch_id,
    quotationNumber: row.quotation_number,
    customerId: row.customer_id,
    status: row.status as QuotationStatus,
    validUntilDate: row.valid_until_date,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyQuotationRepository implements QuotationRepository {
  async list(db: Kysely<TenantDatabase>): Promise<Quotation[]> {
    const rows = await db.selectFrom('quotations').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDomain);
  }

  async listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Quotation & { customerName: string }>> {
    const result = await pageDocuments<Selectable<QuotationsTable> & { party_name: string }>(db, LIST, filters, scope, page);
    return { ...result, rows: result.rows.map((row) => ({ ...toDomain(row), customerName: row.party_name })) };
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<Quotation | null> {
    const row = await db.selectFrom('quotations').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateQuotationRow): Promise<Quotation> {
    const row = await db
      .insertInto('quotations')
      .values({
        branch_id: await resolveBranchId(db, { branchId: input.branchId }),
        id: randomUUID(),
        quotation_number: input.quotationNumber,
        customer_id: input.customerId,
        status: 'draft',
        valid_until_date: input.validUntilDate,
        notes: input.notes,
        custom_fields: JSON.stringify(input.customFields ?? {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateQuotationRow): Promise<Quotation | null> {
    const row = await db
      .updateTable('quotations')
      .set({
        ...(input.validUntilDate !== undefined ? { valid_until_date: input.validUntilDate } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.customFields !== undefined ? { custom_fields: JSON.stringify(input.customFields) } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: QuotationStatus,
    expectedStatus?: QuotationStatus | QuotationStatus[],
  ): Promise<Quotation | null> {
    const row = await db
      .updateTable('quotations')
      .set({ status, updated_at: new Date() })
      .where('id', '=', id)
      .$if(expectedStatus !== undefined, (q) =>
        q.where('status', 'in', ([] as QuotationStatus[]).concat(expectedStatus ?? [])),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('quotations').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
