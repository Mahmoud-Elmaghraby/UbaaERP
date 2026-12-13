import { z } from 'zod';

/** Validated once at boot: a missing or malformed value stops the process with every problem listed at once. */
const envSchema = z.object({
  STOREFRONT_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres connection string'),
  STOREFRONT_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  /** Signs the storefront's own tokens (customers + panel staff). Never the ERP's JWT_ACCESS_SECRET. */
  STOREFRONT_JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  STOREFRONT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  STOREFRONT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(60),
  STOREFRONT_STAFF_TTL_SECONDS: z.coerce.number().int().min(300).max(86400).default(28800),
  /** Requests per minute per client IP on each sign-in route (brute force is also capped by the account lockout). */
  STOREFRONT_AUTH_THROTTLE_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  /** How often connected clients' catalogue and prices are re-synced; 0 turns the worker off (tests). */
  STOREFRONT_SYNC_INTERVAL_SECONDS: z.coerce.number().int().min(0).max(86400).default(900),
  /** How often pending orders are pushed to the source; 0 turns the worker off (tests). */
  STOREFRONT_PUSH_INTERVAL_SECONDS: z.coerce.number().int().min(0).max(3600).default(5),
  /** How often order-status notifications are sent through Expo Push; 0 turns the worker off. */
  STOREFRONT_NOTIFY_INTERVAL_SECONDS: z.coerce.number().int().min(0).max(3600).default(5),
  /** Expo Push API base; only changed to point at a stub. */
  STOREFRONT_EXPO_PUSH_URL: z.url().default('https://exp.host/--/api/v2/push'),
  /** The API's public address, for links handed out (the privacy-policy page). Defaults to localhost:STOREFRONT_PORT. */
  STOREFRONT_PUBLIC_URL: z.url().optional(),
  /** Optional: Expo's access token, needed only once "enhanced push security" is turned on for the Expo project. */
  STOREFRONT_EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
  /** AES-256-GCM key (32 bytes, base64) for clients' connector settings; needed once a client is connected. */
  STOREFRONT_SECRETS_KEY: z.string().optional(),
  /**
   * Browser origins allowed to call the API, comma-separated. Empty = no CORS: the native app and the panel (same
   * origin) don't need it; it is for the customer app's web build in development (http://localhost:8081).
   */
  STOREFRONT_CORS_ORIGINS: z
    .string()
    .optional()
    .transform((v) => (v ?? '').split(',').map((o) => o.trim()).filter(Boolean))
    .pipe(z.array(z.url())),
});
export type StorefrontEnv = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, string | undefined>): StorefrontEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid storefront-api environment: ${problems}`);
  }
  return result.data;
}
