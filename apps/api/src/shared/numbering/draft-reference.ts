import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';

/**
 * Documents numbered at posting / confirmation (gaps #72 / #73, migrations 0152 / 0153): until then a draft carries
 * a temporary reference `DRAFT-000123` from its own Postgres sequence, so deleting a draft never leaves a gap in the
 * official series. Drafts made before those migrations already hold an official number and keep it.
 */
export const DRAFT_REFERENCE_PREFIX = 'DRAFT-';

export function hasDraftReference(documentNumber: string): boolean {
  return documentNumber.startsWith(DRAFT_REFERENCE_PREFIX);
}

/** The next draft reference from a per-tenant sequence (search_path selects the tenant's schema). */
export async function nextDraftReference(
  db: Kysely<TenantDatabase>,
  sequence: 'purchase_invoice_draft_seq' | 'purchase_return_draft_seq',
): Promise<string> {
  const { rows } = await sql<{ n: string }>`SELECT nextval(${sequence})::text AS n`.execute(db);
  return `${DRAFT_REFERENCE_PREFIX}${rows[0]!.n.padStart(6, '0')}`;
}
