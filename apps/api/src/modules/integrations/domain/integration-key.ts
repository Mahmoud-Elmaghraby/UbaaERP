import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IntegrationScope } from '@erp-platform/contracts';

/**
 * Integration API keys (docs/product/storefront-phase1-plan.md §4.2): `ubk_<tenantId>_<keyId>_<secret>`. The tenant
 * and key ids let a request find its own schema and row directly; only a SHA-256 of the 256-bit secret is stored
 * (high entropy: a fast hash is enough, and the comparison is constant-time). Pure.
 */
const PREFIX = 'ubk';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY_PATTERN = new RegExp(`^${PREFIX}_(${UUID})_(${UUID})_([A-Za-z0-9_-]{43})$`);

export interface ParsedIntegrationKey {
  tenantId: string;
  keyId: string;
  secret: string;
}

export function newIntegrationKey(tenantId: string, keyId: string): { key: string; secretHash: string; prefix: string } {
  const secret = randomBytes(32).toString('base64url');
  const key = `${PREFIX}_${tenantId}_${keyId}_${secret}`;
  return { key, secretHash: hashSecret(secret), prefix: `${PREFIX}_…${secret.slice(0, 6)}` };
}

export function parseIntegrationKey(raw: string): ParsedIntegrationKey | null {
  const m = KEY_PATTERN.exec(raw.trim());
  return m ? { tenantId: m[1], keyId: m[2], secret: m[3] } : null;
}

export const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex');

export function secretMatches(secret: string, storedHash: string): boolean {
  const a = Buffer.from(hashSecret(secret), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function hasScope(granted: readonly string[], needed: IntegrationScope): boolean {
  return granted.includes(needed);
}
