import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type SelectQueryBuilder, type Selectable } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { JournalEntriesTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  JournalEntryRepository,
  CreateJournalEntryRow,
  UpdateJournalEntryRow,
} from '../../application/ports/journal-entry.repository';
import type {
  JournalEntry,
  JournalEntryFilters,
  JournalEntryPage,
  JournalEntryPageRequest,
  JournalEntryStatus,
} from '../../domain/journal-entry.entity';
import { branchOfSource, mainBranchId } from '../../../../shared/branches/branch-resolver';

function toDomain(row: Selectable<JournalEntriesTable>): JournalEntry {
  return {
    id: row.id,
    entryNumber: row.entry_number,
    entryDate: row.entry_date,
    currency: row.currency,
    status: row.status as JournalEntry['status'],
    source: row.source as JournalEntry['source'],
    description: row.description,
    reversalOfEntryId: row.reversal_of_entry_id,
    postedAt: row.posted_at,
    notes: row.notes,
    customFields: (row.custom_fields ?? {}) as Record<string, unknown>,
    sourceReferenceType: row.source_reference_type,
    sourceReferenceId: row.source_reference_id,
    branchId: row.branch_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** `%term%` for ILIKE, with the user's own % _ \\ taken literally. */
function likeTerm(value: string): string {
  return `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Every list filter, applied to a query over `journal_entries` (aliased `je`). The amount range
 * compares the entry's total debits; the account filter needs any one line on the account.
 */
async function applyFilters<O>(
  db: Kysely<TenantDatabase>,
  query: SelectQueryBuilder<TenantDatabase & { je: JournalEntriesTable }, 'je', O>,
  filters: JournalEntryFilters = {},
): Promise<SelectQueryBuilder<TenantDatabase & { je: JournalEntriesTable }, 'je', O>> {
  let q = query;
  if (filters.status) q = q.where('je.status', '=', filters.status);
  if (filters.source) q = q.where('je.source', '=', filters.source);
  if (filters.sourceType) {
    const type = filters.sourceType;
    q = q.where((eb) =>
      eb.or([eb('je.source_reference_type', '=', type), eb('je.source_reference_type', 'like', `${type}:%`)]),
    );
  }
  if (filters.fromDate) q = q.where('je.entry_date', '>=', filters.fromDate);
  if (filters.toDate) q = q.where('je.entry_date', '<=', filters.toDate);
  if (filters.entryNumber) q = q.where('je.entry_number', 'ilike', likeTerm(filters.entryNumber));
  if (filters.search) {
    const term = likeTerm(filters.search);
    q = q.where((eb) => eb.or([eb('je.description', 'ilike', term), eb('je.entry_number', 'ilike', term)]));
  }
  if (filters.accountId) {
    const accountId = filters.accountId;
    q = q.where((eb) =>
      eb.exists(
        eb
          .selectFrom('journal_entry_lines as l')
          .select(sql<number>`1`.as('one'))
          .whereRef('l.journal_entry_id', '=', 'je.id')
          .where('l.account_id', '=', accountId),
      ),
    );
  }
  if (filters.minAmountMinorUnits !== undefined || filters.maxAmountMinorUnits !== undefined) {
    const total = sql<string>`(select coalesce(sum(l.debit_amount), 0) from journal_entry_lines l where l.journal_entry_id = je.id)`;
    if (filters.minAmountMinorUnits !== undefined) {
      q = q.where(total, '>=', filters.minAmountMinorUnits.toString());
    }
    if (filters.maxAmountMinorUnits !== undefined) {
      q = q.where(total, '<=', filters.maxAmountMinorUnits.toString());
    }
  }
  if (filters.branchId) {
    const branchId = filters.branchId;
    const isMain = (await mainBranchId(db)) === branchId;
    q = q.where((eb) => (isMain ? eb.or([eb('je.branch_id', '=', branchId), eb('je.branch_id', 'is', null)]) : eb('je.branch_id', '=', branchId)));
  }
  if (filters.allowedBranchIds && filters.allowedBranchIds.length > 0) {
    const allowed = filters.allowedBranchIds;
    const includesMain = allowed.includes(await mainBranchId(db));
    q = q.where((eb) =>
      includesMain ? eb.or([eb('je.branch_id', 'in', allowed), eb('je.branch_id', 'is', null)]) : eb('je.branch_id', 'in', allowed),
    );
  }
  return q;
}

export class KyselyJournalEntryRepository implements JournalEntryRepository {
  async list(db: Kysely<TenantDatabase>, filters?: JournalEntryFilters): Promise<JournalEntry[]> {
    const query = await applyFilters(db, db.selectFrom('journal_entries as je').selectAll('je'), filters);
    const rows = await query.orderBy('je.entry_date', 'desc').orderBy('je.entry_number', 'desc').execute();
    return rows.map(toDomain);
  }

  async listPage(
    db: Kysely<TenantDatabase>,
    filters: JournalEntryFilters,
    page: JournalEntryPageRequest,
  ): Promise<JournalEntryPage> {
    const counted = await applyFilters(
      db,
      db.selectFrom('journal_entries as je').select((eb) => eb.fn.countAll<string>().as('count')),
      filters,
    );
    const rowsQuery = await applyFilters(
      db,
      db
        .selectFrom('journal_entries as je')
        .selectAll('je')
        .select(
          sql<string>`(select coalesce(sum(l.debit_amount), 0) from journal_entry_lines l where l.journal_entry_id = je.id)`.as(
            'total_debit',
          ),
        ),
      filters,
    );
    const [countRow, rows] = await Promise.all([
      counted.executeTakeFirst(),
      rowsQuery
        .orderBy('je.entry_date', 'desc')
        .orderBy('je.entry_number', 'desc')
        .orderBy('je.created_at', 'desc')
        .limit(page.limit)
        .offset(page.offset)
        .execute(),
    ]);
    return {
      items: rows.map(({ total_debit, ...row }) => ({
        ...toDomain(row),
        totalAmount: Money.fromMinorUnits(BigInt(total_debit ?? '0'), row.currency),
      })),
      total: Number(countRow?.count ?? 0),
      limit: page.limit,
      offset: page.offset,
    };
  }

  async findById(db: Kysely<TenantDatabase>, id: string): Promise<JournalEntry | null> {
    const row = await db.selectFrom('journal_entries').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateJournalEntryRow): Promise<JournalEntry> {
    const row = await db
      .insertInto('journal_entries')
      .values({
        id: randomUUID(),
        entry_number: input.entryNumber,
        entry_date: input.entryDate,
        currency: input.currency,
        source: input.source,
        description: input.description ?? null,
        reversal_of_entry_id: input.reversalOfEntryId ?? null,
        notes: input.notes ?? null,
        custom_fields: JSON.stringify(input.customFields ?? {}),
        source_reference_type: input.sourceReferenceType ?? null,
        source_reference_id: input.sourceReferenceId ?? null,
        branch_id:
          input.branchId ??
          (await branchOfSource(db, input.sourceReferenceType, input.sourceReferenceId)) ??
          (await mainBranchId(db)),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async findBySourceReference(
    db: Kysely<TenantDatabase>,
    sourceReferenceType: string,
    sourceReferenceId: string,
  ): Promise<JournalEntry | null> {
    const row = await db
      .selectFrom('journal_entries')
      .selectAll()
      .where('source_reference_type', '=', sourceReferenceType)
      .where('source_reference_id', '=', sourceReferenceId)
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateJournalEntryRow): Promise<JournalEntry | null> {
    const row = await db
      .updateTable('journal_entries')
      .set({
        ...(input.entryDate !== undefined ? { entry_date: input.entryDate } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.customFields !== undefined ? { custom_fields: JSON.stringify(input.customFields) } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .where('status', '=', 'draft')
      .returningAll()
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async updateStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    status: JournalEntryStatus,
    postedAt?: Date | null,
    expectedStatus?: JournalEntryStatus,
  ): Promise<JournalEntry | null> {
    let query = db
      .updateTable('journal_entries')
      .set({
        status,
        ...(postedAt !== undefined ? { posted_at: postedAt } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id);
    if (expectedStatus) query = query.where('status', '=', expectedStatus);
    const row = await query.returningAll().executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async findActiveReversalOf(db: Kysely<TenantDatabase>, id: string): Promise<JournalEntry | null> {
    const row = await db
      .selectFrom('journal_entries')
      .selectAll()
      .where('reversal_of_entry_id', '=', id)
      .where('status', '!=', 'cancelled')
      .executeTakeFirst();
    return row ? toDomain(row) : null;
  }

  async listBySourceReferenceId(db: Kysely<TenantDatabase>, sourceReferenceId: string): Promise<JournalEntry[]> {
    const rows = await db
      .selectFrom('journal_entries')
      .selectAll()
      .where('source_reference_id', '=', sourceReferenceId)
      .orderBy('created_at')
      .execute();
    return rows.map(toDomain);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<boolean> {
    const result = await db.deleteFrom('journal_entries').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
