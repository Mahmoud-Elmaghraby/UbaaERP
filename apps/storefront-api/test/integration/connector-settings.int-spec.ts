import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaClient } from '../../src/database/public/prisma-client';
import { ConnectorRegistry } from '../../src/modules/connectors/connector-registry';
import { UbaaConnector } from '../../src/modules/connectors/ubaa/ubaa-connector';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/**
 * Client settings → the real ConnectorRegistry (plan step 11): the panel saves the ERP URL, key and webhook secret
 * only after "whoami" succeeds against that ERP (a local stand-in here); they are stored AES-256-GCM encrypted and
 * the registry builds a UbaaConnector from them. The key and secret never come back out.
 */
const prisma = new PrismaClient();
const KEY = 'ubk_t_k_abcdefghijklmnopqrstuvwxyz012345';
/** Reaches Ubaa but may only read the catalogue. */
const NARROW_KEY = 'ubk_t_n_abcdefghijklmnopqrstuvwxyz012345';
const ALL_SCOPES = ['catalog:read', 'customers:read', 'orders:write', 'orders:read', 'statements:read'];
let sf: TestStorefront;
let app: INestApplication;
let erp: Server;
let erpUrl: string;
let staff: string;
const H = () => ({ 'x-storefront-tenant': sf.slug });
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  process.env.STOREFRONT_SECRETS_KEY = randomBytes(32).toString('base64');
  erp = createServer((req, res) => {
    const full = req.headers.authorization === `Bearer ${KEY}`;
    const ok = req.url === '/integration/v1/me' && (full || req.headers.authorization === `Bearer ${NARROW_KEY}`);
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { tenantName: 'Alomda', keyName: 'Ordering app', scopes: full ? ALL_SCOPES : ['catalog:read'] } : { code: 'INTEGRATION.INVALID_KEY' }));
  });
  await new Promise<void>((resolve) => erp.listen(0, '127.0.0.1', resolve));
  erpUrl = `http://127.0.0.1:${(erp.address() as AddressInfo).port}`;
  sf = await provisionTestStorefront(prisma);
  await createStaffUser(sf.db, { email: 'staff@x.test', name: 'Staff', password: 'staff-password-1' });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication({ rawBody: true });
  await app.init();
  staff = (await http().post('/panel/v1/auth/login').set(H()).send({ email: 'staff@x.test', password: 'staff-password-1' }).expect(200)).body.accessToken;
});

afterAll(async () => {
  await app.close();
  await sf.drop();
  await prisma.$disconnect();
  await new Promise((resolve) => erp.close(resolve));
  delete process.env.STOREFRONT_SECRETS_KEY;
});

it('saves the settings encrypted only after a successful test, and builds a Ubaa connector from them', async () => {
  const tenant = { id: sf.id, slug: sf.slug, schemaName: sf.schemaName };
  const before = await http().get('/panel/v1/connector').set(H()).auth(staff, { type: 'bearer' }).expect(200);
  expect(before.body).toEqual({ connected: false, baseUrl: null, keyPrefix: null, test: null });
  await expect(app.get(ConnectorRegistry).forTenant(tenant)).rejects.toMatchObject({ response: { code: 'connector_not_configured' } });

  const settings = { baseUrl: erpUrl, apiKey: KEY, webhookSecret: 'whsec_0123456789abcdefghijklmnop' };
  // A wrong key: tested, refused, nothing saved.
  const wrong = await http().put('/panel/v1/connector').set(H()).auth(staff, { type: 'bearer' }).send({ ...settings, apiKey: `${KEY}x` }).expect(200);
  expect(wrong.body).toMatchObject({ connected: false, test: { ok: false, error: 'invalid_key' } });

  // A key that reaches Ubaa but lacks scopes the storefront uses: refused up front, naming them (gap #118).
  const narrow = await http().put('/panel/v1/connector').set(H()).auth(staff, { type: 'bearer' }).send({ ...settings, apiKey: NARROW_KEY }).expect(200);
  expect(narrow.body).toMatchObject({
    connected: false,
    test: { ok: false, error: 'missing_scopes', missingScopes: ['customers:read', 'orders:write', 'orders:read', 'statements:read'] },
  });

  const saved = await http().put('/panel/v1/connector').set(H()).auth(staff, { type: 'bearer' }).send(settings).expect(200);
  expect(saved.body).toEqual({ connected: true, baseUrl: erpUrl, keyPrefix: KEY.slice(0, 12), test: { ok: true, tenantName: 'Alomda', keyName: 'Ordering app', error: null, missingScopes: [] } });
  expect(JSON.stringify(saved.body)).not.toContain(KEY);

  const row = await prisma.storefrontTenant.findUniqueOrThrow({ where: { id: sf.id } });
  expect(row.connectorType).toBe('ubaa');
  expect(row.connectorConfig).not.toContain(KEY);
  expect(row.connectorConfig).not.toContain('whsec_');

  expect(await app.get(ConnectorRegistry).forTenant(tenant)).toBeInstanceOf(UbaaConnector);
  const tested = await http().post('/panel/v1/connector/test').set(H()).auth(staff, { type: 'bearer' }).expect(200);
  expect(tested.body.test).toMatchObject({ ok: true, tenantName: 'Alomda' });

  // Staff only.
  await http().get('/panel/v1/connector').set(H()).expect(401);
});
