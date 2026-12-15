// Loaded first, as a side effect, before any other import: several
// modules read process.env at decorator-evaluation time (e.g.
// TenancyModule's mustGetDatabaseUrl(), AuthInfraModule's
// mustGetAccessSecret()), which happens as soon as AppModule's import
// graph is required below — so .env must already be loaded by then.
// Previously nothing loaded it for the actual server (only Prisma's
// CLI incidentally auto-loads .env for the db:* scripts that import
// @prisma/client — a fragile, undocumented side effect this makes
// explicit and applies uniformly instead).
import 'dotenv/config';
import 'reflect-metadata';
import cookieParser from 'cookie-parser';
import { stableQueryMiddleware } from './shared/http/stable-query.middleware';
import helmet from 'helmet';
import { NestFactory } from '@nestjs/core';
import { DomainExceptionFilter } from './shared/errors/domain-exception.filter';
import { UnexpectedExceptionFilter } from './shared/errors/unexpected-exception.filter';
import { validateEnv } from './shared/config/env.validation';
import { isDesktopMode } from './shared/config/deployment';
import { initErrorMonitoring, reportError } from './shared/monitoring/error-monitoring';
import { inlineScriptHashes, serveWebApp } from './shared/desktop/serve-web-app';
import type { NestExpressApplication } from '@nestjs/platform-express';

async function bootstrap() {
  // Validated before AppModule is even imported (a dynamic import,
  // deliberately, not the usual static one) — several of AppModule's
  // own transitive imports read required env vars at decorator/factory
  // evaluation time (TenancyModule's mustGetDatabaseUrl(),
  // AuthInfraModule's mustGetAccessSecret()), which happens as soon as
  // that module graph is loaded. A static `import { AppModule }` at the
  // top of this file would resolve before this line ever ran (ES
  // imports are hoisted), so those individual checks would throw first,
  // one at a time, defeating the point of an aggregated upfront check.
  // Deferring the import to here guarantees validateEnv() genuinely
  // runs first and reports every problem at once.
  validateEnv();
  // Off unless SENTRY_DSN is set; never on the desktop build (shared/monitoring/error-monitoring.ts).
  initErrorMonitoring('api');
  const { AppModule } = await import('./app.module');

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Express's default JSON limit is 100kb: a month of fingerprint punches (gap #15) or a product /
  // customer import is several MB. Zod still caps each endpoint's row count.
  app.useBodyParser('json', { limit: '10mb' });
  // Order matters, and it is the REVERSE of what it looks like: Nest
  // reverses the global filters list (router-exception-filters.js:
  // `setCustomFilters(filters.reverse())`) and uses the first one whose
  // @Catch() matches — so the LAST filter passed here is tried FIRST.
  // The bare @Catch() UnexpectedExceptionFilter must therefore come first
  // (tried last, the catch-all net) and DomainExceptionFilter last (tried
  // first). With the opposite order every domain error (invalid login,
  // not found, business rules…) was swallowed by the catch-all and
  // returned to the client as a generic 500 instead of its real status.
  app.useGlobalFilters(new UnexpectedExceptionFilter(), new DomainExceptionFilter());
  // helmet() sets the standard set of security response headers (HSTS,
  // X-Content-Type-Options, X-Frame-Options, a conservative default CSP,
  // etc.) that were previously entirely absent from every response.
  //
  // Desktop is served over plain http (localhost, and the shop's LAN when
  // network access is on), so the two https-assuming defaults are turned
  // off there: HSTS, and CSP's upgrade-insecure-requests (which would make
  // a LAN browser rewrite every asset URL to https and load nothing).
  // It also serves the web app itself, whose index.html carries one small
  // inline script (pre-paint theme) — allowed by hash, not 'unsafe-inline'.
  const webDistPath = isDesktopMode() ? process.env.WEB_DIST_PATH : undefined;
  app.use(
    isDesktopMode()
      ? helmet({
          hsts: false,
          contentSecurityPolicy: {
            directives: {
              upgradeInsecureRequests: null,
              scriptSrc: ["'self'", ...(webDistPath ? inlineScriptHashes(webDistPath) : [])],
            },
          },
        })
      : helmet(),
  );
  // Reads the httpOnly refresh-token cookie AuthController sets/reads
  // (claude/settings-module-audit.md §2.2/Task 9) — Express's req.cookies
  // is undefined without this middleware; there is no built-in
  // alternative in @nestjs/platform-express.
  app.use(cookieParser());
  // Interceptors narrow reports by writing to req.query — keep those writes (Express 5).
  app.use(stableQueryMiddleware);
  // apps/web (Vite dev server, e.g. http://localhost:5173) is a different
  // origin from the API (http://localhost:3000), so without CORS the
  // browser silently blocks every request before a response ever comes
  // back — found live: login kept failing with a generic network error
  // that the frontend was (until also fixed) misreporting as "invalid
  // credentials". CORS_ORIGIN accepts a comma-separated allowlist for
  // when a real origin is known (e.g. the eventual production web
  // origin, tied to the still-deferred hosting decision — CLAUDE.md §12).
  //
  // Previously, an unset CORS_ORIGIN silently reflected the request's
  // own origin in every environment — convenient for local dev, but a
  // real cross-tenant CSRF-adjacent risk if it ever shipped to
  // production unnoticed. Now: in production, CORS_ORIGIN is required
  // and boot fails loudly without it (the same "fail loudly, don't
  // guess" discipline already used for JWT_ACCESS_SECRET); everywhere
  // else, an unset value still reflects the request's origin for local
  // dev/testing convenience, with a console warning so it's never a
  // silent default.
  const corsOrigin = process.env.CORS_ORIGIN?.split(',').map((origin) => origin.trim());
  if (!corsOrigin && process.env.NODE_ENV === 'production') {
    throw new Error(
      'CORS_ORIGIN is not set. Refusing to start in production with CORS reflecting any request origin — set an explicit comma-separated allowlist.',
    );
  }
  if (!corsOrigin) {
    // eslint-disable-next-line no-console
    console.warn(
      '[cors] CORS_ORIGIN is not set — reflecting the request origin (dev-only behavior). Set CORS_ORIGIN before deploying.',
    );
  }
  // credentials: true is required for the browser to send/receive the
  // httpOnly refresh-token cookie cross-origin (apps/web's dev server is
  // a different origin from this API) — without it, fetch() silently
  // drops Set-Cookie on the response and never attaches the cookie on
  // the next request, regardless of the cookie's own SameSite setting.
  app.enableCors({ origin: corsOrigin ?? true, credentials: true });
  // Behind a reverse proxy every request comes from the proxy's address, so the login rate limits would count all
  // users as one. TRUST_PROXY = the number of proxies in front (e.g. 1), set with the hosting (security review
  // 2026-12-09); unset = no proxy trusted, as before.
  const trustProxy = process.env.TRUST_PROXY?.trim();
  if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
  // Required for TenantConnectionManager.onApplicationShutdown to actually
  // run (NestJS lifecycle shutdown hooks are opt-in) — without this, every
  // per-tenant pg.Pool leaks connections on process exit instead of
  // closing cleanly.
  app.enableShutdownHooks();
  // Desktop: the same process serves the built web app (see serveWebApp).
  if (webDistPath) {
    serveWebApp(app, webDistPath);
  }
  // HOST lets the desktop app bind to 127.0.0.1 only (network access off)
  // or 0.0.0.0 (on); unset keeps Nest's default (all interfaces).
  const host = process.env.HOST;
  const port = process.env.PORT ?? 3000;
  if (host) await app.listen(port, host);
  else await app.listen(port);
}

// A promise nobody awaited that fails (a background job, a listener) must not take the server down
// with it — on the desktop that closed the app's window. Logged with its stack instead.
process.on('unhandledRejection', (reason) => {
  console.error('[api] unhandled rejection:', reason instanceof Error ? reason.stack : reason);
  reportError(reason, { tags: { source: 'unhandledRejection' } });
});

bootstrap().catch((err: unknown) => {
  // Start-up failures still stop the process (the desktop shell reports them).
  console.error('[api] failed to start:', err instanceof Error ? err.stack : err);
  process.exit(1);
});
