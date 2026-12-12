import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { newIntegrationKey } from '../domain/integration-key';
import { INTEGRATION_SCOPE_METADATA_KEY, IntegrationKeyGuard } from './integration-key.guard';

/**
 * Mirrors PlanFeatureGuard's two layers (CLAUDE.md §2.8): the plan must include 'storefront' for every method; the
 * tenant toggle only blocks writes. Plus the key itself (unknown tenant, unknown / revoked key, wrong secret) and the
 * route's scope.
 */
describe('IntegrationKeyGuard', () => {
  const tenantId = randomUUID();
  const keyId = randomUUID();
  const { key, secretHash } = newIntegrationKey(tenantId, keyId);
  let row: Record<string, unknown> | undefined;
  let granted: string[];
  let disabled: string[];
  let tenantExists: boolean;
  const updates: unknown[] = [];

  const chain = {
    selectFrom: () => chain,
    select: () => chain,
    where: () => chain,
    executeTakeFirst: async () => row,
    updateTable: () => ({ set: () => ({ where: () => ({ execute: async () => updates.push(1) }) }) }),
  };
  const guard = (scope?: string) => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'get').mockImplementation((k) => (k === INTEGRATION_SCOPE_METADATA_KEY ? scope : undefined));
    return new IntegrationKeyGuard(
      reflector,
      { tenant: { findUnique: async () => (tenantExists ? { name: 'Alomda', schemaName: 'tenant_a' } : null) } } as never,
      { getClient: () => chain } as never,
      { resolveFeatureKeysForSchema: async () => granted } as never,
      { listDisabledFeatureKeys: async () => disabled } as never,
    );
  };
  const ctx = (method: string, authorization?: string) => {
    const req: Record<string, unknown> = { method, headers: { authorization } };
    return { req, context: { switchToHttp: () => ({ getRequest: () => req }), getHandler: () => null, getClass: () => null } as unknown as ExecutionContext };
  };

  beforeEach(() => {
    row = { id: keyId, name: 'storefront', key_hash: secretHash, scopes: ['catalog:read'], revoked_at: null, last_used_at: null };
    granted = [FEATURE_KEYS.STOREFRONT];
    disabled = [];
    tenantExists = true;
  });

  it('lets a valid key through and attaches the tenant', async () => {
    const { req, context } = ctx('GET', `Bearer ${key}`);
    await expect(guard('catalog:read').canActivate(context)).resolves.toBe(true);
    expect(req.integration).toMatchObject({ tenantId, schema: 'tenant_a', keyId, scopes: ['catalog:read'] });
    expect(updates.length).toBeGreaterThan(0);
  });

  it.each([
    ['no header', undefined],
    ['a user JWT', 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x'],
    ['a malformed key', `Bearer ${key.slice(0, -2)}`],
  ])('refuses %s with 401', async (_, header) => {
    await expect(guard().canActivate(ctx('GET', header).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses an unknown tenant, an unknown or revoked key and a wrong secret with 401', async () => {
    tenantExists = false;
    await expect(guard().canActivate(ctx('GET', `Bearer ${key}`).context)).rejects.toBeInstanceOf(UnauthorizedException);
    tenantExists = true;
    row = undefined;
    await expect(guard().canActivate(ctx('GET', `Bearer ${key}`).context)).rejects.toBeInstanceOf(UnauthorizedException);
    row = { id: keyId, name: 'x', key_hash: secretHash, scopes: ['catalog:read'], revoked_at: new Date(), last_used_at: null };
    await expect(guard().canActivate(ctx('GET', `Bearer ${key}`).context)).rejects.toBeInstanceOf(UnauthorizedException);
    row = { id: keyId, name: 'x', key_hash: newIntegrationKey(tenantId, keyId).secretHash, scopes: ['catalog:read'], revoked_at: null, last_used_at: null };
    await expect(guard().canActivate(ctx('GET', `Bearer ${key}`).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('layer 1: a plan without storefront refuses every method', async () => {
    granted = [FEATURE_KEYS.ACCOUNTING];
    await expect(guard().canActivate(ctx('GET', `Bearer ${key}`).context)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard().canActivate(ctx('POST', `Bearer ${key}`).context)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('layer 2: the tenant switch blocks writes but not reads', async () => {
    disabled = [FEATURE_KEYS.STOREFRONT];
    await expect(guard().canActivate(ctx('GET', `Bearer ${key}`).context)).resolves.toBe(true);
    await expect(guard().canActivate(ctx('POST', `Bearer ${key}`).context)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("refuses a route whose scope the key doesn't hold", async () => {
    await expect(guard('orders:write').canActivate(ctx('POST', `Bearer ${key}`).context)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
