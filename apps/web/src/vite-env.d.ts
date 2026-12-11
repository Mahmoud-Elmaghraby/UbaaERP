/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the NestJS API. Defaults to http://localhost:3000 when unset. */
  readonly VITE_API_BASE_URL?: string;
  /** Sentry project DSN (lib/error-monitoring.ts); monitoring is off when unset. */
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_SENTRY_ENVIRONMENT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
