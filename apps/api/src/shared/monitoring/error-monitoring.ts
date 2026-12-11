import * as Sentry from '@sentry/node';
import { isDesktopMode } from '../config/deployment';

/**
 * Error monitoring (go-live gate item 7): unexpected server errors, outbox events that give up, tenant migrations
 * that fail and promises nobody awaited are sent to Sentry, which alerts by email / chat.
 *
 * Off unless SENTRY_DSN is set, and always off on the desktop build (offline, CLAUDE.md §2.4). Nothing personal
 * leaves the server: no request bodies, cookies, auth headers or query strings, no IP; the user is only an id
 * and the company only its schema name. Errors only, no performance tracing.
 */
let enabled = false;

export function initErrorMonitoring(component: 'api' | 'migrations'): boolean {
  const dsn = process.env.SENTRY_DSN;
  if (enabled || !dsn || isDesktopMode()) return enabled;
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'production',
    release: process.env.APP_VERSION,
    // Collect nothing about the request or the user beyond what reportError sets; beforeSend scrubs again.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
    },
    tracesSampleRate: 0,
    initialScope: { tags: { component } },
    beforeSend: scrubEvent,
  });
  enabled = true;
  return true;
}

export interface ErrorContext {
  /** The tenant's schema (no names or other data of the company). */
  schema?: string;
  userId?: string;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
}

export function reportError(error: unknown, context: ErrorContext = {}): void {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    if (context.schema) scope.setTag('tenant_schema', context.schema);
    if (context.userId) scope.setUser({ id: context.userId });
    for (const [key, value] of Object.entries(context.tags ?? {})) scope.setTag(key, value);
    if (context.extra) scope.setExtras(context.extra);
    Sentry.captureException(error);
  });
}

/** Before a command-line run exits (migrations): waits for queued reports to be sent. */
export async function flushErrorMonitoring(timeoutMs = 3000): Promise<void> {
  if (enabled) await Sentry.flush(timeoutMs);
}

const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'x-tenant-schema', 'x-forwarded-for', 'x-real-ip']);

/** Exported for its unit test. */
export function scrubEvent<T extends Sentry.ErrorEvent>(event: T): T {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (event.request.headers) {
      for (const name of Object.keys(event.request.headers)) {
        if (SENSITIVE_HEADERS.has(name.toLowerCase())) delete event.request.headers[name];
      }
    }
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
  return event;
}
