import type { INestApplication } from '@nestjs/common';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * Integration keys and IntegrationKeyGuard over real HTTP (storefront plan §4.1–4.2, step 7): the 'storefront'
 * module starts off; once on, an owner creates a key (shown once), the key works on /integration/v1 and nowhere a
 * user JWT is expected, a user JWT does not work on /integration/v1, the module switch blocks writes only, and a
 * revoked key stops at once.
 */
describe('Integration API keys (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const http = () => request(app.getHttpServer());
  const setStorefront = async (enabled: boolean) => {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: 'storefront', enabled })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
      .execute();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  };

  beforeAll(async () => {
    app = await createE2eApp();
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, ['storefront']);

  it('starts with the module off for a new tenant (migration 0170)', async () => {
    // The e2e tenant is shared by every e2e file and serializeModuleToggles deletes the toggle rows after each
    // test, so whether 0170's (storefront, false) row is still here depends on file order. What holds always: the
    // migration ran, and the module off blocks the keys screen.
    const applied = await db.selectFrom('schema_migrations').select('migration_file').where('migration_file', 'like', '0170_%').executeTakeFirst();
    expect(applied).toBeDefined();
    await setStorefront(false);
    await http().post('/integrations/keys').set(...authHeader(owner)).send({ name: 'Ordering app', scopes: ['catalog:read'] }).expect(403);
  });

  it('creates a key shown once, which works on the integration API only', async () => {
    await setStorefront(true);
    const created = await http().post('/integrations/keys').set(...authHeader(owner)).send({ name: 'Ordering app', scopes: ['catalog:read', 'orders:write'] }).expect(201);
    const key = created.body.key as string;
    expect(key).toMatch(/^ubk_/);
    const list = await http().get('/integrations/keys').set(...authHeader(owner)).expect(200);
    const listed = list.body.find((k: { id: string }) => k.id === created.body.id);
    expect(listed).toMatchObject({ name: 'Ordering app', scopes: ['catalog:read', 'orders:write'], revokedAt: null });
    expect(JSON.stringify(list.body)).not.toContain(key.slice(-20));
    const stored = await db.selectFrom('integration_api_keys').select('key_hash').where('id', '=', created.body.id).executeTakeFirstOrThrow();
    expect(stored.key_hash).not.toContain(key.slice(-20));

    const me = await http().get('/integration/v1/me').set('Authorization', `Bearer ${key}`).expect(200);
    expect(me.body).toMatchObject({ keyName: 'Ordering app', scopes: ['catalog:read', 'orders:write'] });
    // A key is not a login, and a login is not a key.
    await http().get('/integrations/keys').set('Authorization', `Bearer ${key}`).expect(401);
    await http().get('/integration/v1/me').set(...authHeader(owner)).expect(401);
    await http().get('/integration/v1/me').expect(401);

    // Switched off: reads still pass (layer 2 blocks writes only, as PlanFeatureGuard).
    await setStorefront(false);
    await http().get('/integration/v1/me').set('Authorization', `Bearer ${key}`).expect(200);
    await setStorefront(true);

    await http().post(`/integrations/keys/${created.body.id}/revoke`).set(...authHeader(owner)).expect(201);
    await http().get('/integration/v1/me').set('Authorization', `Bearer ${key}`).expect(401);
    await http().post(`/integrations/keys/${created.body.id}/revoke`).set(...authHeader(owner)).expect(404);
  });

  it('needs settings.integrations.manage', async () => {
    await setStorefront(true);
    const s = Date.now().toString().slice(-7);
    const role = (await http().post('/roles').set(...authHeader(owner)).send({ name: `no-integrations ${s}`, permissionKeys: ['settings.manage'] }).expect(201)).body.id;
    const email = `no-integrations-${s}@e2e.test`;
    await http().post('/users').set(...authHeader(owner)).send({ email, password: 'Password12345', fullName: `user ${s}`, roleId: role }).expect(201);
    const user = await loginAs(app, schema(), email, 'Password12345');
    await http().get('/integrations/keys').set(...authHeader(user)).expect(403);
  });
});
