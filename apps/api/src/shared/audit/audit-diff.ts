import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';

/**
 * Field-level before / after for the audit trail (gap #58). Tables, columns and label expressions here are fixed
 * literals from decorators and this file — never request input — so sql.raw is safe.
 */

export interface AuditFieldChange {
  /** The column ('credit_limit_amount'), or 'custom_fields.<key>' for one custom field. */
  field: string;
  from?: unknown;
  to?: unknown;
  /** The name behind a reference (the rep's name for sales_rep_id…), as it was at the time. */
  fromLabel?: string | null;
  toLabel?: string | null;
}

export interface AuditChildSpec {
  /** The child table (price_list_items). */
  table: string;
  /** Its column pointing at the record; omitted = every row of the table (key / value settings). */
  parentKey?: string;
  /** Columns that identify one child row across a replace (product_id + product_variant_id + min_quantity). */
  key: string[];
  /** Short name for the child kind, shown in the history ('item'). */
  name: string;
}

export interface AuditChildChange {
  name: string;
  /** The child's identity, e.g. { product_id: …, product_variant_id: … }, with labels. */
  key: AuditFieldChange[];
  change: 'added' | 'removed' | 'changed';
  fields: AuditFieldChange[];
}

type Row = Record<string, unknown>;

/** Never recorded: bookkeeping columns and anything secret-looking. */
const IGNORED = new Set(['id', 'created_at', 'updated_at', 'search_vector', 'password_hash', 'two_factor_secret']);
const SECRET = /password|secret|token|certificate|private|_hash$|encrypted/i;
const JSON_COLUMNS = new Set(['custom_fields', 'attributes', 'value', 'settings']);
const MAX_TEXT = 200;
const MAX_CHANGES = 200;

/** Reference columns → the table and the expression naming a row of it. */
const REFERENCES: Record<string, { table: string; label: string }> = {
  sales_rep_id: { table: 'sales_reps', label: 'name' },
  customer_group_id: { table: 'customer_groups', label: 'name' },
  price_list_id: { table: 'price_lists', label: 'name' },
  branch_id: { table: 'branches', label: 'name' },
  customer_id: { table: 'customers', label: 'name' },
  supplier_id: { table: 'suppliers', label: 'name' },
  product_id: { table: 'products', label: 'name' },
  product_variant_id: { table: 'product_variants', label: 'sku' },
  category_id: { table: 'product_categories', label: 'name' },
  product_category_id: { table: 'product_categories', label: 'name' },
  brand_id: { table: 'product_brands', label: 'name' },
  unit_of_measure_id: { table: 'units_of_measure', label: 'name' },
  warehouse_id: { table: 'warehouses', label: 'name' },
  treasury_id: { table: 'treasuries', label: 'name' },
  cost_center_id: { table: 'cost_centers', label: "code || ' ' || name" },
  tax_rule_id: { table: 'tax_rules', label: 'name' },
  withholding_tax_rule_id: { table: 'tax_rules', label: 'name' },
  department_id: { table: 'hr_departments', label: 'name' },
  job_title_id: { table: 'hr_job_titles', label: 'name' },
  employee_id: { table: 'employees', label: 'full_name' },
  user_id: { table: 'users', label: 'full_name' },
  role_id: { table: 'roles', label: 'name' },
  sales_channel_id: { table: 'sales_channels', label: 'name' },
  shift_id: { table: 'hr_shifts', label: 'name' },
};
const ACCOUNT = { table: 'chart_of_accounts', label: "code || ' ' || name" };

function referenceOf(column: string): { table: string; label: string } | undefined {
  if (REFERENCES[column]) return REFERENCES[column];
  if (column === 'account_id' || column.endsWith('_account_id')) return ACCOUNT;
  return undefined;
}

function normalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' && value.length > MAX_TEXT) return `${value.slice(0, MAX_TEXT)}…`;
  if (value !== null && typeof value === 'object') {
    const json = JSON.stringify(value);
    return json.length > MAX_TEXT * 2 ? `${json.slice(0, MAX_TEXT * 2)}…` : value;
  }
  return value;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a ?? null)) === JSON.stringify(normalize(b ?? null));
}

function parseJson(value: unknown): Row | null {
  if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) return value as Row;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Row) : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function loadRow(db: Kysely<TenantDatabase>, table: string, keyColumn: string, key: string | null): Promise<Row | null> {
  const result =
    key === null
      ? await sql<Row>`SELECT * FROM ${sql.raw(table)} LIMIT 1`.execute(db)
      : await sql<Row>`SELECT * FROM ${sql.raw(table)} WHERE ${sql.raw(keyColumn)}::text = ${key}`.execute(db);
  return result.rows[0] ?? null;
}

export async function loadChildren(db: Kysely<TenantDatabase>, specs: AuditChildSpec[], parentId: string | null): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  for (const spec of specs) {
    const result = spec.parentKey
      ? parentId === null
        ? { rows: [] as Row[] }
        : await sql<Row>`SELECT * FROM ${sql.raw(spec.table)} WHERE ${sql.raw(spec.parentKey)}::text = ${parentId}`.execute(db)
      : await sql<Row>`SELECT * FROM ${sql.raw(spec.table)}`.execute(db);
    out.set(spec.table, result.rows);
  }
  return out;
}

/** Each changed column (and each changed custom field), secrets masked. */
function rawDiff(before: Row | null, after: Row | null, skip: ReadonlySet<string> = new Set()): AuditFieldChange[] {
  const changes: AuditFieldChange[] = [];
  const columns = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const column of columns) {
    if (IGNORED.has(column) || skip.has(column)) continue;
    const from = before?.[column] ?? null;
    const to = after?.[column] ?? null;
    if (same(from, to)) continue;
    if (SECRET.test(column)) {
      changes.push({ field: column, from: from === null ? null : '••••', to: to === null ? null : '••••' });
      continue;
    }
    const fromJson = JSON_COLUMNS.has(column) ? parseJson(from) : null;
    const toJson = JSON_COLUMNS.has(column) ? parseJson(to) : null;
    if (fromJson || toJson) {
      for (const key of new Set([...Object.keys(fromJson ?? {}), ...Object.keys(toJson ?? {})])) {
        const a = fromJson?.[key] ?? null;
        const b = toJson?.[key] ?? null;
        if (!same(a, b)) changes.push({ field: `${column}.${key}`, from: normalize(a), to: normalize(b) });
      }
      continue;
    }
    changes.push({ field: column, from: normalize(from), to: normalize(to) });
  }
  return changes.slice(0, MAX_CHANGES);
}

/** Names the referenced rows of every reference column in the changes (one query per referenced table). */
async function labelled(db: Kysely<TenantDatabase>, changes: AuditFieldChange[]): Promise<AuditFieldChange[]> {
  const wanted = new Map<string, { ref: { table: string; label: string }; ids: Set<string> }>();
  for (const change of changes) {
    const ref = referenceOf(change.field);
    if (!ref) continue;
    const entry = wanted.get(`${ref.table}|${ref.label}`) ?? { ref, ids: new Set<string>() };
    for (const value of [change.from, change.to]) if (typeof value === 'string' && value) entry.ids.add(value);
    wanted.set(`${ref.table}|${ref.label}`, entry);
  }
  const names = new Map<string, string>();
  for (const [key, { ref, ids }] of wanted) {
    if (ids.size === 0) continue;
    try {
      const rows = await sql<{ id: string; label: string }>`
        SELECT id::text AS id, (${sql.raw(ref.label)})::text AS label FROM ${sql.raw(ref.table)} WHERE id::text = ANY(${[...ids]})
      `.execute(db);
      for (const row of rows.rows) names.set(`${key}|${row.id}`, row.label);
    } catch {
      // A missing table / column only costs the name.
    }
  }
  return changes.map((change) => {
    const ref = referenceOf(change.field);
    if (!ref) return change;
    const key = `${ref.table}|${ref.label}`;
    const name = (value: unknown) => (typeof value === 'string' ? (names.get(`${key}|${value}`) ?? null) : null);
    const out: AuditFieldChange = { ...change };
    if (change.from !== undefined && change.from !== null) out.fromLabel = name(change.from);
    if (change.to !== undefined && change.to !== null) out.toLabel = name(change.to);
    return out;
  });
}

/** What changed between the two versions of a record, references named. */
export async function diffRows(db: Kysely<TenantDatabase>, before: Row | null, after: Row | null): Promise<AuditFieldChange[]> {
  return labelled(db, rawDiff(before, after));
}

/** A created ('to') or deleted ('from') record's filled-in fields. */
export async function snapshotFields(db: Kysely<TenantDatabase>, row: Row | null, side: 'from' | 'to'): Promise<AuditFieldChange[]> {
  if (!row) return [];
  const changes = rawDiff(side === 'from' ? row : null, side === 'to' ? row : null).filter((change) => {
    const value = side === 'from' ? change.from : change.to;
    return value !== null && value !== '' && value !== false;
  });
  return labelled(db, changes);
}

function childKey(row: Row, spec: AuditChildSpec): string {
  return spec.key.map((column) => String(row[column] ?? '')).join('|');
}

/** Child rows added, removed or changed, matched by their key columns. */
export async function diffChildren(
  db: Kysely<TenantDatabase>,
  specs: AuditChildSpec[],
  before: Map<string, Row[]> | null,
  after: Map<string, Row[]> | null,
): Promise<AuditChildChange[]> {
  const out: AuditChildChange[] = [];
  for (const spec of specs) {
    const skip = new Set([...spec.key, ...(spec.parentKey ? [spec.parentKey] : [])]);
    const was = new Map((before?.get(spec.table) ?? []).map((row) => [childKey(row, spec), row]));
    const now = new Map((after?.get(spec.table) ?? []).map((row) => [childKey(row, spec), row]));
    for (const key of new Set([...was.keys(), ...now.keys()])) {
      if (out.length >= MAX_CHANGES) break;
      const a = was.get(key) ?? null;
      const b = now.get(key) ?? null;
      const fields = rawDiff(a, b, skip);
      if (a && b && fields.length === 0) continue;
      const identity = b ?? a!;
      out.push({
        name: spec.name,
        key: spec.key.map((column) => ({ field: column, to: normalize(identity[column] ?? null) })),
        change: !a ? 'added' : !b ? 'removed' : 'changed',
        fields: a && b ? fields : fields.filter((f) => (a ? f.from : f.to) !== null),
      });
    }
  }
  // Name every reference of every child in one pass (one query per referenced table, not per row).
  const flat = out.flatMap((child) => [...child.key, ...child.fields]);
  const named = await labelled(db, flat);
  let index = 0;
  for (const child of out) {
    child.key = named.slice(index, index + child.key.length);
    index += child.key.length;
    child.fields = named.slice(index, index + child.fields.length);
    index += child.fields.length;
  }
  return out;
}
