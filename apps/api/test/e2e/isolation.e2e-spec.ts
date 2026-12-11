import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_LIMITED_EMAIL, E2E_LIMITED_PASSWORD, E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { collectRoutes } from './route-discovery';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { createTestTenant, dropTestTenant, mustGetTestDatabaseUrl, type ProvisionedTestTenant } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * Go-live gate item 2 (docs/handover/09-roadmap-backlog.md): permanent isolation tests that run in CI on every PR.
 *  - company vs company: one tenant's token never reaches another tenant's schema, whatever the request says;
 *  - branch vs branch: a branch-limited user neither sees nor writes another branch's data;
 *  - rep vs rep: a rep limited to their own records doesn't reach another rep's attachments;
 *  - no permission: a user without permissions calling the API directly is refused on every guarded route.
 */
describe('Isolation (e2e): company, branch, permission', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let other: ProvisionedTestTenant;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const OTHER_EMAIL = 'owner@isolation-other.local';
  const OTHER_PASSWORD = 'OtherOwner12345';
  const password = 'Password12345';

  beforeAll(async () => {
    app = await createE2eApp();
    other = await createTestTenant('isolation', { email: OTHER_EMAIL, password: OTHER_PASSWORD, fullName: 'Other Company Owner' });
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    // Provisioning a second company runs every tenant migration (slow while the other suites run).
  }, 300_000);

  afterAll(async () => {
    await app.close();
    if (other) await dropTestTenant(other);
  });

  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };
  const suffix = () => `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;

  describe('company vs company (tenant schemas)', () => {
    let otherOwner: LoggedInSession;
    let otherBranchId: string;

    beforeAll(async () => {
      otherOwner = await loginAs(app, other.schemaName, OTHER_EMAIL, OTHER_PASSWORD);
      const s = suffix();
      otherBranchId = (
        await request(app.getHttpServer())
          .post('/branches')
          .set(...authHeader(otherOwner))
          .send({ name: `فرع الشركة الأخرى ${s}`, code: `OC-${s}` })
          .expect(status(201))
      ).body.id as string;
    });

    it("one company's password does not sign in to another company", async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .set('x-tenant-schema', other.schemaName)
        .send({ email: E2E_OWNER_EMAIL, password: E2E_OWNER_PASSWORD });
      expect(res.status).toBe(401);
    });

    it('a token reads only its own company, whatever tenant header is sent', async () => {
      const server = app.getHttpServer();
      const list = await request(server).get('/branches').set(...authHeader(owner)).set('x-tenant-schema', other.schemaName).expect(200);
      expect((list.body as { id: string }[]).map((b) => b.id)).not.toContain(otherBranchId);

      const one = await request(server).get(`/branches/${otherBranchId}`).set(...authHeader(owner)).set('x-tenant-schema', other.schemaName);
      expect(one.status).toBe(404);
    });

    it("a token cannot change another company's records by id", async () => {
      const res = await request(app.getHttpServer())
        .patch(`/branches/${otherBranchId}`)
        .set(...authHeader(owner))
        .set('x-tenant-schema', other.schemaName)
        .send({ name: 'تم الاختراق' });
      expect(res.status).toBe(404);

      const still = await request(app.getHttpServer()).get(`/branches/${otherBranchId}`).set(...authHeader(otherOwner)).expect(200);
      expect(still.body.name).not.toBe('تم الاختراق');
    });

    it('a token whose company was edited, or signed with another key, is refused', async () => {
      const server = app.getHttpServer();
      const [header, payload, signature] = owner.accessToken.split('.');
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
      const retargeted = Buffer.from(JSON.stringify({ ...claims, schema: other.schemaName })).toString('base64url');

      const edited = `${header}.${retargeted}.${signature}`;
      const unsignedClaims = { ...claims };
      delete unsignedClaims.iat;
      delete unsignedClaims.exp;
      const foreignKey = new JwtService({ secret: 'not-the-server-secret' }).sign({ ...unsignedClaims, schema: other.schemaName });
      const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${retargeted}.`;

      for (const token of [edited, foreignKey, unsigned]) {
        const res = await request(server).get('/branches').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(401);
      }
    });
  });

  describe('branch vs branch', () => {
    it("a branch-limited user neither lists, opens nor creates another branch's treasury", async () => {
      const server = app.getHttpServer();
      const auth = authHeader(owner);
      const s = suffix();
      const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
      const hq = branches.find((b) => b.isMain)!.id;
      const shop = (await request(server).post('/branches').set(...auth).send({ name: `فرع عزل ${s}`, code: `IS-${s}` }).expect(status(201))).body.id as string;
      const newSafe = (code: string, branchId: string) =>
        request(server)
          .post('/treasuries')
          .set(...auth)
          .send({ code, name: `خزنة ${code}`, kind: 'cash', currency: 'EGP', branchId })
          .expect(status(201))
          .then((r) => r.body.id as string);
      const hqSafe = await newSafe(`ISH-${s}`, hq);
      const shopSafe = await newSafe(`ISS-${s}`, shop);

      const role = (
        await request(server)
          .post('/roles')
          .set(...auth)
          .send({ name: `shop treasurer ${s}`, permissionKeys: ['treasury.view', 'treasury.manage'] })
          .expect(status(201))
      ).body.id as string;
      const email = `shop-treasurer-${s}@e2e.test`;
      const userId = (
        await request(server).post('/users').set(...auth).send({ email, password, fullName: `Shop treasurer ${s}`, roleId: role }).expect(status(201))
      ).body.id as string;
      await request(server).patch(`/users/${userId}/branch-access`).set(...auth).send({ branchIds: [shop] }).expect(status(200));
      const clerk = authHeader(await loginAs(app, schema(), email, password));

      const visible = ((await request(server).get('/treasuries').set(...clerk).expect(200)).body as { id: string }[]).map((t) => t.id);
      expect(visible).toContain(shopSafe);
      expect(visible).not.toContain(hqSafe);

      const opened = await request(server).get(`/treasuries/${hqSafe}`).set(...clerk);
      expect([opened.status, opened.body.code]).toEqual([403, 'BRANCH.ACCESS_DENIED']);

      const created = await request(server)
        .post('/treasuries')
        .set(...clerk)
        .send({ code: `ISX-${s}`, name: `خزنة مرفوضة ${s}`, kind: 'cash', currency: 'EGP', branchId: hq });
      expect(created.status).toBe(403);
    });
  });

  describe('rep vs rep (own records only)', () => {
    let db: Kysely<TenantDatabase>;
    beforeAll(() => {
      db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    });
    afterAll(async () => {
      await db.destroy();
    });
    serializeModuleToggles(() => db, ['sales.reps']);
    beforeEach(async () => {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: 'sales.reps', enabled: true })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
        .execute();
      owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    });

    it("a rep limited to their own records neither lists nor opens another rep's customer attachments", async () => {
      const server = app.getHttpServer();
      const auth = authHeader(owner);
      const s = suffix();
      const role = (
        await request(server).post('/roles').set(...auth).send({ name: `own rep ${s}`, permissionKeys: ['sales.view', 'sales.create'] }).expect(status(201))
      ).body.id as string;
      const email = `own-rep-${s}@e2e.test`;
      const userId = (
        await request(server).post('/users').set(...auth).send({ email, password, fullName: `Own rep ${s}`, roleId: role }).expect(status(201))
      ).body.id as string;
      const newRep = (code: string, user: string | null) =>
        request(server).post('/sales-reps').set(...auth).send({ code, name: `مندوب ${code}`, userId: user }).expect(status(201)).then((r) => r.body.id as string);
      const mine = await newRep(`OR-${s}`, userId);
      const theirs = await newRep(`TR-${s}`, null);
      const newCustomer = (name: string, salesRepId: string) =>
        request(server).post('/customers').set(...auth).send({ name, defaultCurrency: 'EGP', salesRepId }).expect(status(201)).then((r) => r.body.id as string);
      const ownCustomer = await newCustomer(`عميل مندوبي ${s}`, mine);
      const otherCustomer = await newCustomer(`عميل مندوب آخر ${s}`, theirs);

      const rep = authHeader(await loginAs(app, schema(), email, password));
      await request(server).get(`/attachments?entityType=customer&entityId=${ownCustomer}`).set(...rep).expect(status(200));
      const other = await request(server).get(`/attachments?entityType=customer&entityId=${otherCustomer}`).set(...rep);
      expect([other.status, other.body.code]).toEqual([403, 'SALES.SCOPE_DENIED']);
    });
  });

  describe('a user without permissions calling the API directly', () => {
    it('is refused (403) on every route that has a permission rule', async () => {
      const server = app.getHttpServer();
      const limited = authHeader(await loginAs(app, schema(), E2E_LIMITED_EMAIL, E2E_LIMITED_PASSWORD));
      const guarded = collectRoutes(app).filter(
        (r) => r.guards.includes('PermissionsGuard') && (r.permissions.length > 0 || r.anyPermissions.length > 0),
      );
      expect(guarded.length).toBeGreaterThan(400);

      const id = randomUUID();
      const allowed: string[] = [];
      for (const route of guarded) {
        // Express 5 paths: drop optional groups, fill params and wildcards.
        const path = route.path.replace(/\{[^}]*\}/g, '').replace(/:\w+/g, id).replace(/\*\w+/g, 'x');
        const verb = route.verb.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
        if (!['get', 'post', 'put', 'patch', 'delete'].includes(verb)) continue;
        const res = await request(server)[verb](path).set(...limited).send({});
        if (res.status !== 403) allowed.push(`${route.verb} ${route.path} → ${res.status}`);
      }
      expect(allowed).toEqual([]);
    });
  });
});
