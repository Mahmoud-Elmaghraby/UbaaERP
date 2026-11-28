import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AUDIT_ENTITY_KEY, AUDIT_KEY, AUDITED_BY_EVENTS_KEY, NO_AUDIT_KEY } from './audit-changes.interceptor';

/**
 * Gap #58: every write the API accepts leaves an audit trail. Each non-GET route of every controller must be one of:
 *  - on a controller with @AuditChanges (recorded by AuditChangesInterceptor, field by field when it has a table);
 *  - on a controller with @AuditedByEvents (its service emits a domain / Outbox event the audit listener records);
 *  - a route with its own @AuditAction(module, entity);
 *  - marked @NoAudit('<reason>') — not a change at all, or recorded by the service itself.
 * A new controller that writes without any of these fails here, so the gap can't quietly come back.
 */
function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllerFiles(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

const SRC = join(__dirname, '..', '..');

describe('audit coverage (gap #58)', () => {
  const uncovered: string[] = [];
  const reasonless: string[] = [];

  beforeAll(() => {
    for (const file of controllerFiles(SRC)) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(file) as Record<string, unknown>;
      for (const value of Object.values(exported)) {
        if (typeof value !== 'function' || Reflect.getMetadata(PATH_METADATA, value) === undefined) continue;
        const controller = value as { prototype: Record<string, unknown>; name: string };
        const audited = Reflect.getMetadata(AUDIT_KEY, controller) !== undefined;
        const byEvents = typeof Reflect.getMetadata(AUDITED_BY_EVENTS_KEY, controller) === 'string';
        for (const key of Object.getOwnPropertyNames(controller.prototype)) {
          const handler = controller.prototype[key];
          if (key === 'constructor' || typeof handler !== 'function') continue;
          const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
          if (method === undefined || method === RequestMethod.GET) continue;
          const skip = Reflect.getMetadata(NO_AUDIT_KEY, handler) as unknown;
          if (skip !== undefined && (typeof skip !== 'string' || skip.trim() === '')) reasonless.push(`${controller.name}.${key}`);
          const own = (Reflect.getMetadata(AUDIT_ENTITY_KEY, handler) as { module?: string } | undefined)?.module !== undefined;
          if (!audited && !byEvents && !own && skip === undefined) uncovered.push(`${controller.name}.${key}`);
        }
      }
    }
  });

  it('every write route is audited, audited by events, or explicitly exempt', () => {
    expect(uncovered).toEqual([]);
  });

  it('every exemption says why', () => {
    expect(reasonless).toEqual([]);
  });
});
