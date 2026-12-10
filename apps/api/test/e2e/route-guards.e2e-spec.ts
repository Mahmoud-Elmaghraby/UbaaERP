import type { INestApplication } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { createE2eApp } from './app';
import { ANY_PERMISSIONS_METADATA_KEY, PERMISSIONS_METADATA_KEY } from '../../src/shared/auth/require-permissions.decorator';
import { FEATURE_METADATA_KEY } from '../../src/shared/auth/require-feature.decorator';

interface RouteInfo {
  controller: string;
  handler: string;
  verb: string;
  path: string;
  guards: string[];
  permissions: string[];
  anyPermissions: string[];
  features: string[];
}

function collectRoutes(app: INestApplication): RouteInfo[] {
  const discovery = app.get(DiscoveryService);
  const scanner = app.get(MetadataScanner);
  const routes: RouteInfo[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as Record<string, unknown> | undefined;
    if (!instance || !wrapper.metatype) continue;
    const cls = wrapper.metatype as unknown as object;
    const prefix = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '');
    const prototype = Object.getPrototypeOf(instance) as object;
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = (prototype as Record<string, unknown>)[name] as object;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (path === undefined || method === undefined) continue;
      const names = (list: unknown[] | undefined) =>
        (list ?? []).map((guard) => (typeof guard === 'function' ? guard.name : (guard as object).constructor.name));
      const own = <T>(key: string): T | undefined => Reflect.getMetadata(key, handler) as T | undefined;
      const fromClass = <T>(key: string): T | undefined => Reflect.getMetadata(key, cls) as T | undefined;
      routes.push({
        controller: (cls as { name: string }).name,
        handler: name,
        verb: RequestMethod[method],
        path: `/${[prefix, ...(Array.isArray(path) ? path : [path])].filter(Boolean).join('/')}`.replace(/\/+/g, '/'),
        guards: [...names(fromClass<unknown[]>(GUARDS_METADATA)), ...names(own<unknown[]>(GUARDS_METADATA))],
        // PermissionsGuard: the handler's rule overrides the class's (getAllAndOverride).
        permissions: own<string[]>(PERMISSIONS_METADATA_KEY) ?? fromClass<string[]>(PERMISSIONS_METADATA_KEY) ?? [],
        anyPermissions: own<string[]>(ANY_PERMISSIONS_METADATA_KEY) ?? fromClass<string[]>(ANY_PERMISSIONS_METADATA_KEY) ?? [],
        // PlanFeatureGuard: class and handler keys both apply.
        features: [fromClass<string>(FEATURE_METADATA_KEY), own<string>(FEATURE_METADATA_KEY)].filter((k): k is string => Boolean(k)),
      });
    }
  }
  return routes;
}

describe('Route guards (every endpoint, read from the running app)', () => {
  let app: INestApplication;
  let routes: RouteInfo[];

  beforeAll(async () => {
    app = await createE2eApp();
    routes = collectRoutes(app);
  });

  afterAll(async () => {
    await app.close();
  });

  const key = (route: RouteInfo) => `${route.verb} ${route.path}`;
  const offenders = (rows: RouteInfo[]) => rows.map(key).sort();

  it('found the whole API', () => {
    expect(routes.length).toBeGreaterThan(500);
  });

  it('every route needs a login, except the reviewed public ones', () => {
    expect(offenders(routes.filter((route) => !route.guards.includes('JwtAuthGuard')))).toEqual([...PUBLIC_ROUTES].sort());
  });

  it('every logged-in route runs the permissions guard, except the ones that check inside', () => {
    const missing = routes.filter((route) => route.guards.includes('JwtAuthGuard') && !route.guards.includes('PermissionsGuard'));
    expect(offenders(missing)).toEqual([...CHECKED_INSIDE].sort());
  });

  it('a route without a permission rule is a reviewed self-service / shared read', () => {
    const open = routes.filter(
      (route) => route.guards.includes('PermissionsGuard') && route.permissions.length === 0 && route.anyPermissions.length === 0,
    );
    expect(offenders(open)).toEqual([...ANY_LOGGED_IN_USER].sort());
  });

  it('every route of an optional module runs PlanFeatureGuard (CLAUDE.md §2.8)', () => {
    expect(offenders(routes.filter((route) => route.features.length > 0 && !route.guards.includes('PlanFeatureGuard')))).toEqual([]);
  });
});

/** No login: health, the desktop first run, sign-in itself, share links and stored files (signed / token checked inside). */
const PUBLIC_ROUTES = [
  'GET /health/',
  'GET /files/*path',
  'GET /public/documents/:token',
  'GET /runtime',
  'POST /desktop/setup',
  'POST /auth/login',
  'POST /auth/login/verify-2fa',
  'POST /auth/refresh',
  'POST /auth/logout',
  'POST /auth/forgot-password',
  'POST /auth/reset-password',
];

/**
 * Logged in, no route-level rule: attachments check the permission of the record's document type in the handler;
 * background-status returns only the open outbox count / failure reason of the document id asked about (W5).
 */
const CHECKED_INSIDE = [
  'GET /background-status/:entityId',
  'GET /attachments/',
  'POST /attachments/',
  'GET /attachments/:id/download-url',
  'DELETE /attachments/:id',
];

/**
 * Any logged-in user: the user's own account (password, PIN, 2FA, sessions), the company profile / switches /
 * currencies every screen reads, and printing (PrintService checks the document type's permission).
 */
const ANY_LOGGED_IN_USER = [
  'GET /print/document-types',
  'GET /print/:documentType/:id',
  'GET /settings/',
  'GET /app-settings/',
  'GET /currencies/',
  'POST /users/me/change-password',
  'GET /users/me/pos-pin',
  'POST /users/me/pos-pin',
  'POST /users/me/pos-pin/remove',
  'POST /users/me/revoke-sessions',
  'GET /users/me/2fa/status',
  'POST /users/me/2fa/setup',
  'POST /users/me/2fa/confirm',
  'POST /users/me/2fa/disable',
];
