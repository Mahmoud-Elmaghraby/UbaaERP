import { applyDecorators, Injectable, SetMetadata, UseInterceptors, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { JwtAccessPayload } from '../auth/jwt-payload.type';
import type { DomainEventPayload } from '../events/domain-event';
import { TenantConnectionManager } from '../tenancy/tenant-connection-manager';
import { diffChildren, diffRows, loadChildren, loadRow, snapshotFields, type AuditChildChange, type AuditChildSpec, type AuditFieldChange } from './audit-diff';

export const AUDIT_KEY = 'auditChanges';
export const AUDIT_ENTITY_KEY = 'auditEntity';
export const NO_AUDIT_KEY = 'auditChangesSkip';
export const AUDITED_BY_EVENTS_KEY = 'auditedByEvents';
/** Every audit event is emitted under this prefix, never a module's own event name (see below). */
export const AUDIT_EVENT_PREFIX = 'audit';

const SECRET = /password|secret|token|certificate|pin|private/i;
const MAX_VALUE = 500;

export interface AuditEntityOptions {
  /** Table holding the record: it is read before and after the write, and the fields that changed are recorded. */
  table?: string;
  /** Route param carrying the record's key (default 'id'). */
  idParam?: string;
  /** Column the key matches (default 'id'; 'code' for currencies, 'feature_key'…). */
  keyColumn?: string;
  /** A one-row table (tenant settings): the record is its only row. */
  singleton?: boolean;
  /** Child rows written with the record (price-list items…), compared row by row. */
  children?: AuditChildSpec[];
  /** The action recorded, when the method / path would name it wrongly ('barcode_added' rather than 'created'). */
  action?: string;
  /** The record is the signed-in user themself (their own POS PIN…). */
  entityIsActor?: boolean;
}

interface AuditTarget extends AuditEntityOptions {
  module: string;
  entityType: string;
}

/** POST /…/:id/<verb> and a few collection verbs → the action recorded. Anything else posted is a creation. */
const VERBS: Record<string, string> = {
  approve: 'approved',
  reject: 'rejected',
  cancel: 'cancelled',
  post: 'posted',
  confirm: 'confirmed',
  void: 'voided',
  disburse: 'disbursed',
  repay: 'repaid',
  postpone: 'postponed',
  recalculate: 'recalculated',
  reset: 'reset',
  rebuild: 'rebuilt',
  import: 'imported',
  generate: 'generated',
  activate: 'activated',
  deactivate: 'deactivated',
  close: 'closed',
  reopen: 'reopened',
  collect: 'collected',
  bounce: 'bounced',
  allocate: 'allocated',
  'carry-over': 'carried_over',
  match: 'matched',
  unmatch: 'unmatched',
  retry: 'retried',
  restore: 'restored',
  send: 'sent',
  accept: 'accepted',
  submit: 'submitted',
  run: 'run',
  logo: 'updated',
  'share-link': 'shared',
  remove: 'removed',
  dispose: 'disposed',
  book: 'booked',
  ignore: 'ignored',
  'load-stock': 'stock_loaded',
  refresh: 'refreshed',
  dispatch: 'dispatched',
  receive: 'received',
  select: 'selected',
  sync: 'synced',
  primary: 'set_primary',
  'post-due': 'posted',
  'clear-cheque': 'cheque_cleared',
  exchange: 'exchanged',
  returns: 'returned',
  checkout: 'checked_out',
  invite: 'invited',
  setup: 'set_up',
};

/** What a settings-style write sent, without secrets or large values (used when no table is configured). */
export function auditableChanges(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (SECRET.test(key)) {
      out[key] = '••••';
    } else if (value === null || typeof value !== 'object') {
      out[key] = typeof value === 'string' && value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value;
    } else if (JSON.stringify(value).length <= MAX_VALUE) {
      out[key] = value;
    }
  }
  return out;
}

/** The action a write records, from its HTTP method and route path. */
export function auditActionOf(method: string, routePath: string): string {
  if (method === 'DELETE') return 'deleted';
  if (method !== 'POST') return 'updated';
  const last = routePath.split('/').filter(Boolean).pop() ?? '';
  if (last.startsWith(':')) return 'created';
  return VERBS[last] ?? 'created';
}

type AuditRequest = { method: string; user?: JwtAccessPayload; params?: Record<string, string>; body?: unknown };

/**
 * The audit trail of every write that has no domain event of its own (pre-go-live gap #58).
 *
 * With a `table`, the record is read before and after the write and the audit row keeps each field that changed
 * as { field, from, to } (with names for references: a rep, a group, an account…) — Odoo's field tracking — plus
 * child rows (price-list items) added / removed / changed. A creation keeps the new record's fields, a deletion
 * the fields of what was deleted. An update that changed nothing records nothing. Without a table, the request
 * body is kept as before.
 *
 * Emitted as 'audit.<module>.<entity>.<action>' on the Event Bus, which Users & Permissions' DomainAuditListener
 * turns into an audit-log row (CLAUDE.md §2.6). Never under the module's own event names: an action such as
 * 'hr.loan.disbursed' is also an Outbox event that Accounting posts from, and must not fire twice.
 */
@Injectable()
export class AuditChangesInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly emitter: EventEmitter2,
    private readonly connections: TenantConnectionManager,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const classTarget = this.reflector.get<AuditTarget | undefined>(AUDIT_KEY, context.getClass());
    const methodTarget = this.reflector.get<Partial<AuditTarget> | undefined>(AUDIT_ENTITY_KEY, context.getHandler());
    const request = context.switchToHttp().getRequest<AuditRequest>();
    const skip = this.reflector.get<string | undefined>(NO_AUDIT_KEY, context.getHandler());
    if (skip !== undefined || request.method === 'GET' || !request.user) return next.handle();
    // A route's own target (@AuditEntity / @AuditAction) wins; its module defaults to the controller's.
    const module = methodTarget?.module ?? classTarget?.module;
    const entityType = methodTarget?.entityType ?? classTarget?.entityType;
    if (!module || !entityType) return next.handle();
    const target: AuditTarget = methodTarget ? { ...(classTarget ?? {}), ...methodTarget, module, entityType } : classTarget!;
    // A route on another kind of record doesn't read the controller's table or children unless it names its own.
    if (methodTarget && classTarget && methodTarget.entityType && methodTarget.entityType !== classTarget.entityType) {
      if (!('table' in methodTarget)) target.table = undefined;
      if (!('children' in methodTarget)) target.children = undefined;
      if (!('singleton' in methodTarget)) target.singleton = undefined;
    }
    const routePath = (this.reflector.get<string | undefined>(PATH_METADATA, context.getHandler()) ?? '').toString();
    return from(this.audited(request, target, target.action ?? auditActionOf(request.method, routePath), next));
  }

  private async audited(request: AuditRequest, target: AuditTarget, action: string, next: CallHandler): Promise<unknown> {
    const user = request.user!;
    const params = request.params ?? {};
    const keyParam = target.idParam ?? (params.id !== undefined ? 'id' : Object.keys(params).pop());
    const paramKey = target.entityIsActor ? user.sub : keyParam ? params[keyParam] : undefined;
    const db = target.table || target.children ? this.connections.getClient(user.schema) : null;
    const keyColumn = target.keyColumn ?? 'id';

    const readKey = target.singleton ? null : paramKey;
    const canRead = Boolean(db && target.table && (target.singleton || readKey));
    const before = canRead ? await this.safeRow(db!, target.table!, keyColumn, readKey ?? null) : null;
    // Children with a parent need its key; key / value tables (no parentKey) are read whole.
    const childKey = readKey ?? null;
    const beforeChildren = db && target.children && (childKey || !target.table) ? await this.safeChildren(db, target.children, childKey) : null;

    const result = await lastValueFrom(next.handle(), { defaultValue: undefined });

    const resultId = result && typeof result === 'object' ? (result as { id?: unknown }).id : undefined;
    const entityKey = paramKey ?? (typeof resultId === 'string' ? resultId : undefined);
    const metadata: Record<string, unknown> = {};
    try {
      if (db) {
        const afterKey = target.singleton ? null : action === 'deleted' ? null : (entityKey ?? null);
        const after =
          !target.table || action === 'deleted' || (!target.singleton && !afterKey) ? null : await this.safeRow(db, target.table, keyColumn, afterKey);
        const afterChildren = target.children && (afterKey || !target.table) ? await this.safeChildren(db, target.children, afterKey) : null;
        let fields: AuditFieldChange[];
        if (action === 'created' && !before) fields = await snapshotFields(db, after, 'to');
        else if (action === 'deleted') fields = await snapshotFields(db, before, 'from');
        else fields = await diffRows(db, before, after);
        const children: AuditChildChange[] = target.children ? await diffChildren(db, target.children, beforeChildren, afterChildren) : [];
        if (action === 'updated' && fields.length === 0 && children.length === 0) return result; // nothing changed
        if (fields.length > 0) metadata.fields = fields;
        if (children.length > 0) metadata.children = children;
      } else {
        const changes = auditableChanges(request.body);
        if (Object.keys(changes).length > 0) metadata.changes = changes;
      }
    } catch {
      // The write already succeeded; a failed comparison must not turn it into an error. Keep what was sent.
      metadata.changes = auditableChanges(request.body);
    }

    const payload: DomainEventPayload = {
      schema: user.schema,
      entityType: target.entityType,
      entityId: entityKey ?? target.entityType,
      action,
      actorUserId: user.sub,
      metadata,
      occurredAt: new Date(),
    };
    this.emitter.emit(`${AUDIT_EVENT_PREFIX}.${target.module}.${target.entityType}.${action}`, payload);
    return result;
  }

  private async safeRow(...args: Parameters<typeof loadRow>): Promise<Record<string, unknown> | null> {
    try {
      return await loadRow(...args);
    } catch {
      return null;
    }
  }

  private async safeChildren(...args: Parameters<typeof loadChildren>): Promise<Awaited<ReturnType<typeof loadChildren>> | null> {
    try {
      return await loadChildren(...args);
    } catch {
      return null;
    }
  }
}

/**
 * Audit every write of this controller as 'audit.<module>.<entityType>.<action>'. Give the record's `table` so
 * the audit keeps what changed from what to what.
 */
export const AuditChanges = (module: string, entityType: string, options: AuditEntityOptions = {}): ClassDecorator =>
  applyDecorators(SetMetadata(AUDIT_KEY, { module, entityType, ...options }), UseInterceptors(AuditChangesInterceptor));

/** One route of an audited controller acting on another record (a variant of a product, a location of a warehouse…). */
export const AuditEntity = (entityType: string, options: AuditEntityOptions = {}): MethodDecorator =>
  SetMetadata(AUDIT_ENTITY_KEY, { entityType, ...options });

/**
 * One route of a controller that isn't @AuditChanges (a document controller audited by its events) whose write
 * emits no event of its own — allocating a note, sharing a document, editing a draft's lines.
 */
export const AuditAction = (module: string, entityType: string, options: AuditEntityOptions = {}): MethodDecorator =>
  applyDecorators(SetMetadata(AUDIT_ENTITY_KEY, { module, entityType, ...options }), UseInterceptors(AuditChangesInterceptor));

/**
 * A write on an audited controller that the interceptor must not record, with the reason: it is no change at all
 * (allocating a number, a preview), or the service already records it as a domain / Outbox event.
 */
export const NoAudit = (reason: string): MethodDecorator => SetMetadata(NO_AUDIT_KEY, reason);

/**
 * A controller whose every write already emits its own domain or Outbox event (documents: created, posted,
 * cancelled…), which the audit listener records. Posted documents can't be edited — they are corrected by reversal —
 * so their lifecycle events are their full history. Checked by the audit-coverage test.
 */
export const AuditedByEvents = (reason: string): ClassDecorator => SetMetadata(AUDITED_BY_EVENTS_KEY, reason);
