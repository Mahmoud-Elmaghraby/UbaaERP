import type { INestApplication } from '@nestjs/common';
import { createE2eApp } from './app';
import { collectRoutes, type RouteInfo } from './route-discovery';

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

  it('every route needs a login (or an integration key), except the reviewed public ones', () => {
    const open = routes.filter((route) => !route.guards.includes('JwtAuthGuard') && !route.guards.includes('IntegrationKeyGuard'));
    expect(offenders(open)).toEqual([...PUBLIC_ROUTES].sort());
  });

  it('the integration API (storefront plan §4) takes keys, not logins, is rate-limited, and is the only place keys work', () => {
    const integration = routes.filter((route) => route.path.startsWith('/integration/'));
    expect(integration.length).toBeGreaterThan(0);
    for (const route of integration) {
      expect([key(route), route.guards.includes('IntegrationKeyGuard') && route.guards.includes('ThrottlerGuard')]).toEqual([key(route), true]);
      expect([key(route), route.guards.includes('JwtAuthGuard')]).toEqual([key(route), false]);
    }
    expect(offenders(routes.filter((route) => route.guards.includes('IntegrationKeyGuard') && !route.path.startsWith('/integration/')))).toEqual([]);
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
