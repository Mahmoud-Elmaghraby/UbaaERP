import { ForbiddenException, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import type { JwtAccessPayload } from '../auth/jwt-payload.type';
import { formatArMessage } from '../errors/error-messages.ar';
import { TenantConnectionManager } from '../tenancy/tenant-connection-manager';
import { currentRepId, ownedIds, ownsRow, salesScopeOf, type OwnedTable, type SalesScope } from './sales-scope';

/**
 * Reps' "own records only" (gap #61, migration 0146), enforced in one place for every route, the same
 * way BranchAccessInterceptor enforces branches. For a user limited to their own sales records
 * (JwtAccessPayload.salesScope, see sales-scope.ts):
 *  - a customer / sales document by id (open, print, act on) must be theirs;
 *  - a customer, order, invoice, delivery or return named in a request (body or query) must be theirs;
 *  - a customer, order or invoice they create is put on their rep; they can't move one to another rep;
 *  - lists keep only their rows; customer balances keep their customers (totals recomputed);
 *  - the sales analysis shows their rep's sales only.
 * An unlimited user is never touched.
 */

/** First path segment → the table whose ownership decides access by id. */
const DOCUMENTS: Record<string, OwnedTable> = {
  customers: 'customers',
  quotations: 'quotations',
  'sales-orders': 'sales_orders',
  'sales-invoices': 'sales_invoices',
  'sales-returns': 'sales_returns',
  'sales-credit-notes': 'sales_credit_notes',
  'payments-received': 'payments_received',
  'customer-refunds': 'customer_refunds',
  'financial-credit-notes': 'financial_credit_notes',
  deliveries: 'deliveries',
};

const PRINT_TYPES: Record<string, OwnedTable> = {
  quotation: 'quotations',
  sales_order: 'sales_orders',
  sales_invoice: 'sales_invoices',
  sales_return: 'sales_returns',
  sales_credit_note: 'sales_credit_notes',
  payment_received: 'payments_received',
  delivery: 'deliveries',
};

/** Request fields naming a record the user must own. */
const OWNED_KEYS: Record<string, OwnedTable> = {
  customerId: 'customers',
  salesOrderId: 'sales_orders',
  salesInvoiceId: 'sales_invoices',
  deliveryId: 'deliveries',
  salesReturnId: 'sales_returns',
};

/** Create routes whose body carries salesRepId: the new record goes on the user's rep. */
const CREATES_WITH_REP = new Set(['customers', 'sales-orders', 'sales-invoices']);

/** Side lists whose rows point at an owned record by another field. */
const SIDE_LISTS: Record<string, { field: string; table: OwnedTable }> = {
  'sales-installments': { field: 'salesInvoiceId', table: 'sales_invoices' },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Matches no rep: the analysis of a limited user with no rep comes back empty. */
const NO_REP = '00000000-0000-0000-0000-000000000000';

function denied(code: 'SALES.SCOPE_DENIED' | 'SALES.SCOPE_NO_REP' = 'SALES.SCOPE_DENIED'): ForbiddenException {
  return new ForbiddenException({ statusCode: 403, code, message: formatArMessage(code) });
}

type ScopedRequest = { user?: JwtAccessPayload; method: string; path: string; body?: unknown; query?: Record<string, unknown> };

@Injectable()
export class SalesScopeInterceptor implements NestInterceptor {
  constructor(private readonly connections: TenantConnectionManager) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<ScopedRequest>();
    const scope = salesScopeOf(request.user);
    if (!scope) return next.handle();
    return from(this.guarded(request, scope, next));
  }

  private async guarded(request: ScopedRequest, scope: SalesScope, next: CallHandler): Promise<unknown> {
    const db = this.connections.getClient(request.user!.schema);
    // The token says the user is limited; which rep is theirs is read now (gap #114): a user linked to a rep — or
    // unlinked — after logging in gets it on the next request, not after logging in again. Written back on the request
    // so list filters and controllers reading salesScopeOf() see the same rep.
    const fresh = await currentRepId(db, request.user!.sub);
    if (fresh !== scope.repId) {
      scope = { repId: fresh };
      request.user!.salesScope = scope;
    }
    // Lower-cased: Express matches routes regardless of case, so /Sales-Invoices/<id> reaches the same handler.
    const segments = request.path.toLowerCase().split('/').filter(Boolean);
    const route = segments.slice(0, 2).join('/');
    const { repId } = scope;

    if (route === 'sales-reports/analysis') {
      const query = request.query ?? {};
      query.salesRepId = repId ?? NO_REP;
    }

    // Creating or editing: the record stays on the user's own rep.
    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? (request.body as Record<string, unknown>) : null;
    if (CREATES_WITH_REP.has(segments[0] ?? '')) {
      if (request.method === 'POST' && segments.length === 1) {
        if (repId === null) throw denied('SALES.SCOPE_NO_REP');
        if (body) body.salesRepId = repId;
      } else if ((request.method === 'PATCH' || request.method === 'PUT') && body && 'salesRepId' in body && body.salesRepId !== repId) {
        throw denied();
      }
    }

    // A bulk import would create customers on no rep, out of the user's own sight.
    if (route === 'customers/import') throw denied();

    await this.checkOwnedKeys(db, repId, body);
    await this.checkOwnedKeys(db, repId, request.query);

    const target = this.targetOf(segments);
    if (target && !(await ownsRow(db, target.table, target.id, repId))) throw denied();

    const result = await lastValueFrom(next.handle(), { defaultValue: undefined });
    if (request.method !== 'GET') return result;
    if (Array.isArray(result)) return this.filterList(db, repId, segments, result);
    if (route === 'customer-balances' || segments[0] === 'customer-balances') return this.filterBalances(db, repId, result);
    return result;
  }

  /** The owned record a path acts on by id, if any. */
  private targetOf(segments: string[]): { table: OwnedTable; id: string } | null {
    const [first, second, third] = segments;
    let table: OwnedTable | undefined;
    let id: string | undefined;
    if (first === 'print') {
      table = PRINT_TYPES[second ?? ''];
      id = third;
    } else if (first === 'cheques' && second === 'received') {
      table = 'payments_received';
      id = third;
    } else if (first === 'sales-invoices' && second === 'invoiceable') {
      table = 'sales_orders';
      id = third;
    } else if (first) {
      table = DOCUMENTS[first];
      id = second;
    }
    return table && id && UUID.test(id) ? { table, id } : null;
  }

  private async checkOwnedKeys(db: Kysely<TenantDatabase>, repId: string | null, source: unknown): Promise<void> {
    if (!source || typeof source !== 'object') return;
    for (const [key, table] of Object.entries(OWNED_KEYS)) {
      const value = (source as Record<string, unknown>)[key];
      if (typeof value !== 'string' || !UUID.test(value)) continue;
      if (!(await ownsRow(db, table, value, repId))) throw denied();
    }
  }

  /** Keeps the user's own rows of a document list (or its register), or of a side list. */
  private async filterList(db: Kysely<TenantDatabase>, repId: string | null, segments: string[], rows: unknown[]): Promise<unknown[]> {
    if (rows.length === 0 || typeof rows[0] !== 'object' || rows[0] === null) return rows;
    const route = segments.slice(0, 2).join('/');
    const side = SIDE_LISTS[route] ?? (segments.length === 1 ? SIDE_LISTS[segments[0]!] : undefined);
    let table: OwnedTable | undefined;
    let field = 'id';
    if (side) {
      table = side.table;
      field = side.field;
    } else if (route === 'cheques/received' && segments.length === 2) {
      table = 'payments_received';
    } else if (segments.length === 1 || segments[1] === 'register') {
      table = DOCUMENTS[segments[0]!];
    }
    if (!table) return rows;
    const valueOf = (row: unknown) => (row as Record<string, unknown>)[field];
    const ids = rows.map(valueOf).filter((id): id is string => typeof id === 'string');
    const keep = await ownedIds(db, table, ids, repId);
    return rows.filter((row) => keep.has(valueOf(row) as string));
  }

  /** Customer balances: the user's customers only, with the totals added up again from what is left. */
  private async filterBalances(db: Kysely<TenantDatabase>, repId: string | null, result: unknown): Promise<unknown> {
    if (!result || typeof result !== 'object' || !Array.isArray((result as { rows?: unknown }).rows)) return result;
    const report = result as { rows: Record<string, unknown>[]; totals: Record<string, { amountMinorUnits: string; currency: string }> };
    const keep = await ownedIds(db, 'customers', report.rows.map((row) => row.partyId as string), repId);
    const rows = report.rows.filter((row) => keep.has(row.partyId as string));
    const totals: typeof report.totals = {};
    for (const [key, money] of Object.entries(report.totals ?? {})) {
      let sum = 0n;
      for (const row of rows) {
        const bucket = key === 'balance' ? row.balance : (row.aging as Record<string, unknown> | undefined)?.[key];
        const minor = (bucket as { amountMinorUnits?: string } | undefined)?.amountMinorUnits;
        if (minor) sum += BigInt(minor);
      }
      totals[key] = { ...money, amountMinorUnits: sum.toString() };
    }
    return { ...report, rows, totals };
  }
}
