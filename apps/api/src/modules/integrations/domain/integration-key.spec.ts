import { randomUUID } from 'node:crypto';
import { hasScope, newIntegrationKey, parseIntegrationKey, secretMatches } from './integration-key';

describe('integration keys', () => {
  const tenantId = randomUUID();
  const keyId = randomUUID();

  it('round-trips: the key names its tenant and row, and only the hash is needed to check it', () => {
    const { key, secretHash, prefix } = newIntegrationKey(tenantId, keyId);
    const parsed = parseIntegrationKey(key)!;
    expect(parsed).toMatchObject({ tenantId, keyId });
    expect(secretMatches(parsed.secret, secretHash)).toBe(true);
    expect(secretHash).not.toContain(parsed.secret);
    expect(prefix).toMatch(/^ubk_…/);
  });

  it('refuses a wrong secret and malformed keys', () => {
    const { key, secretHash } = newIntegrationKey(tenantId, keyId);
    const other = parseIntegrationKey(newIntegrationKey(tenantId, keyId).key)!;
    expect(secretMatches(other.secret, secretHash)).toBe(false);
    expect(parseIntegrationKey(key.slice(0, -1))).toBeNull();
    expect(parseIntegrationKey(`xx${key.slice(3)}`)).toBeNull();
    expect(parseIntegrationKey('ubk_not_a_key')).toBeNull();
    expect(secretMatches('x', 'zz')).toBe(false);
  });

  it('checks scopes exactly', () => {
    expect(hasScope(['catalog:read'], 'catalog:read')).toBe(true);
    expect(hasScope(['catalog:read'], 'orders:write')).toBe(false);
  });
});
