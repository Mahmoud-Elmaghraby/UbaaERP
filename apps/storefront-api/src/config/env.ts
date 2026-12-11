import { z } from 'zod';

/** Validated once at boot: a missing or malformed value stops the process with every problem listed at once. */
const envSchema = z.object({
  STOREFRONT_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres connection string'),
  STOREFRONT_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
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
