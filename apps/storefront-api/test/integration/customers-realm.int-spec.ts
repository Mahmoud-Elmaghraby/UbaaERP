import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { sql } from 'kysely';
import request from 'supertest';
import { PrismaClient } from '../../src/database/public/prisma-client';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { CUSTOMER_AUDIENCE, TOKEN_ISSUER } from '../../src/shared/auth/token.service';
import { addSourceCustomer, createAppWithFakeConnectors } from '../support/fake-storefront-app';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/**
 * End-to-end over HTTP against a real storefront schema: the customers realm (plan §5–§6, owner 2026-12-11) —
 * invites, sign-up + staff approval, lockout, refresh rotation, revocation, and that a customer reaches only their own
 * account and only with the right kind of token for the right client.
 */
const prisma = new PrismaClient();
let app: INestApplication;
let sf: TestStorefront;
let other: TestStorefront;
let branchId: string;
let staffToken: string;
const STAFF = { email: 'staff@alomda.test', name: 'Staff', password: 'staff-password-1' };

const http = () => request(app.getHttpServer());
const as = (slug: string) => ({ 'x-storefront-tenant': slug });

async function staffLogin(slug = sf.slug) {
  const res = await http().post('/panel/v1/auth/login').set(as(slug)).send({ email: STAFF.email, password: STAFF.password }).expect(200);
  return res.body.accessToken as string;
}

async function invite(phone: string, sourceCustomerId: string) {
  const res = await http()
    .post('/panel/v1/customers/invites')
    .set(as(sf.slug))
    .auth(staffToken, { type: 'bearer' })
    .send({ phone, name: 'Shop owner', shopName: 'Shop', sourceCustomerId, defaultBranchId: branchId })
    .expect(201);
  return res.body as { customerId: string; inviteCode: string; expiresAt: string };
}

async function activeCustomer(phone: string, sourceCustomerId: string, deviceId = 'device-0001') {
  const { inviteCode } = await invite(phone, sourceCustomerId);
  const res = await http().post('/app/v1/auth/accept-invite').set(as(sf.slug)).send({ phone, inviteCode, password: 'customer-pass', deviceId }).expect(200);
  return res.body as { accessToken: string; refreshToken: string; customer: { id: string } };
}

beforeAll(async () => {
  process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '1000';
  sf = await provisionTestStorefront(prisma);
  other = await provisionTestStorefront(prisma);
  branchId = (await sf.db.insertInto('branches').values({ source_id: 'b-1', name: 'Main' }).returning('id').executeTakeFirstOrThrow()).id;
  await createStaffUser(sf.db, STAFF);
  await createStaffUser(other.db, STAFF);
  const created = await createAppWithFakeConnectors();
  app = created.app;
  const fake = created.fakeFor(sf.schemaName);
  // Every source customer the tests link; erp-c-11 stays unknown to the source.
  for (const n of [1, 2, 3, 4, 10, 20, 30, 31, 32, 33, 50, 51, 52]) addSourceCustomer(fake, `erp-c-${n}`, n === 1 ? 'pl-gold' : null);
  staffToken = await staffLogin();
});

afterAll(async () => {
  await app.close();
  await sf.drop();
  await other.drop();
  await prisma.$disconnect();
  delete process.env.STOREFRONT_AUTH_THROTTLE_LIMIT;
});

describe('staff invite', () => {
  it('issues a one-time code that activates the account and opens a session', async () => {
    const { inviteCode, customerId } = await invite('01000000001', 'erp-c-1');
    const stored = await sf.db.selectFrom('customers').selectAll().where('id', '=', customerId).executeTakeFirstOrThrow();
    expect(stored.status).toBe('invited');
    expect(stored.price_list_ref).toBe('pl-gold');
    expect(stored.invite_code_hash).not.toContain(inviteCode);

    await http().post('/app/v1/auth/accept-invite').set(as(sf.slug)).send({ phone: '01000000001', inviteCode: '00000000', password: 'customer-pass', deviceId: 'device-0001' }).expect(401);
    const res = await http().post('/app/v1/auth/accept-invite').set(as(sf.slug)).send({ phone: '+20 100 000 0001', inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(200);
    expect(res.body.customer).toMatchObject({ id: customerId, status: 'active' });

    const me = await http().get('/app/v1/me').set(as(sf.slug)).auth(res.body.accessToken, { type: 'bearer' }).expect(200);
    expect(me.body).toMatchObject({ id: customerId, phone: '01000000001' });

    // The code worked once.
    await http().post('/app/v1/auth/accept-invite').set(as(sf.slug)).send({ phone: '01000000001', inviteCode, password: 'other-pass1', deviceId: 'device-0002' }).expect(401);
    await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01000000001', password: 'customer-pass', deviceId: 'device-0002' }).expect(200);
  });

  it('refuses an expired code, and a re-invite issues a new one', async () => {
    const { inviteCode, customerId } = await invite('01000000002', 'erp-c-2');
    await sf.db.updateTable('customers').set({ invite_expires_at: sql<Date>`now() - interval '1 minute'` }).where('id', '=', customerId).execute();
    await http().post('/app/v1/auth/accept-invite').set(as(sf.slug)).send({ phone: '01000000002', inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(410);

    const re = await http().post(`/panel/v1/customers/${customerId}/reinvite`).set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).expect(200);
    await http().post('/app/v1/auth/accept-invite').set(as(sf.slug)).send({ phone: '01000000002', inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(401);
    await http().post('/app/v1/auth/accept-invite').set(as(sf.slug)).send({ phone: '01000000002', inviteCode: re.body.inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(200);
  });

  it('never links two accounts to one source customer, and checks the branch', async () => {
    await invite('01000000003', 'erp-c-3');
    const dup = await http()
      .post('/panel/v1/customers/invites')
      .set(as(sf.slug))
      .auth(staffToken, { type: 'bearer' })
      .send({ phone: '01000000004', name: 'Other', shopName: null, sourceCustomerId: 'erp-c-3', defaultBranchId: branchId })
      .expect(409);
    expect(dup.body.code).toBe('source_customer_already_linked');
    const badBranch = await http()
      .post('/panel/v1/customers/invites')
      .set(as(sf.slug))
      .auth(staffToken, { type: 'bearer' })
      .send({ phone: '01000000004', name: 'Other', shopName: null, sourceCustomerId: 'erp-c-4', defaultBranchId: '00000000-0000-4000-8000-000000000000' })
      .expect(422);
    expect(badBranch.body.code).toBe('unknown_branch');
    const unknown = await http()
      .post('/panel/v1/customers/invites')
      .set(as(sf.slug))
      .auth(staffToken, { type: 'bearer' })
      .send({ phone: '01000000004', name: 'Other', shopName: null, sourceCustomerId: 'erp-c-11', defaultBranchId: branchId })
      .expect(422);
    expect(unknown.body.code).toBe('unknown_source_customer');
  });
});

describe('self sign-up', () => {
  it('waits for staff approval and link; nothing is reachable before that', async () => {
    const signup = await http().post('/app/v1/auth/signup').set(as(sf.slug)).send({ name: 'New shop', shopName: 'Kiosk', phone: '01100000001', password: 'signup-pass' }).expect(201);
    expect(signup.body).toEqual({ status: 'pending_approval' });

    const early = await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01100000001', password: 'signup-pass', deviceId: 'device-0001' }).expect(403);
    expect(early.body.code).toBe('pending_approval');
    await http().post('/app/v1/auth/signup').set(as(sf.slug)).send({ name: 'Copy', shopName: 'Copy', phone: '01100000001', password: 'another-pass' }).expect(409);

    const pending = await http().get('/panel/v1/customers?status=pending_approval').set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).expect(200);
    const request_ = pending.body.find((c: { phone: string }) => c.phone === '01100000001');
    expect(request_).toMatchObject({ origin: 'signup', status: 'pending_approval', sourceCustomerId: null });

    await http().post(`/panel/v1/customers/${request_.id}/approve`).set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).send({ sourceCustomerId: 'erp-c-10', defaultBranchId: branchId }).expect(200);
    const login = await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01100000001', password: 'signup-pass', deviceId: 'device-0001' }).expect(200);
    expect(login.body.customer.status).toBe('active');
    // Approving twice is refused.
    await http().post(`/panel/v1/customers/${request_.id}/approve`).set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).send({ sourceCustomerId: 'erp-c-10', defaultBranchId: branchId }).expect(409);
  });

  it('a rejected request can apply again', async () => {
    await http().post('/app/v1/auth/signup').set(as(sf.slug)).send({ name: 'Maybe', shopName: 'Maybe', phone: '01100000002', password: 'signup-pass' }).expect(201);
    const row = await sf.db.selectFrom('customers').select('id').where('phone', '=', '01100000002').executeTakeFirstOrThrow();
    await http().post(`/panel/v1/customers/${row.id}/reject`).set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).send({ reason: 'unknown shop' }).expect(200);
    const rejected = await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01100000002', password: 'signup-pass', deviceId: 'device-0001' }).expect(403);
    expect(rejected.body.code).toBe('rejected');
    await http().post('/app/v1/auth/signup').set(as(sf.slug)).send({ name: 'Maybe', shopName: 'Maybe 2', phone: '01100000002', password: 'signup-pass2' }).expect(201);
  });
});

describe('login lockout', () => {
  it('locks the account after 5 wrong passwords, even for the right one', async () => {
    await activeCustomer('01200000001', 'erp-c-20');
    for (let i = 0; i < 5; i++) {
      await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01200000001', password: 'wrong-pass', deviceId: 'device-0001' }).expect(401);
    }
    const locked = await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01200000001', password: 'customer-pass', deviceId: 'device-0001' }).expect(423);
    expect(locked.body.code).toBe('account_locked');
  });

  it('answers an unknown phone exactly like a wrong password', async () => {
    const res = await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01299999999', password: 'whatever1', deviceId: 'device-0001' }).expect(401);
    expect(res.body.code).toBe('invalid_credentials');
  });
});

describe('sessions', () => {
  it('rotates the refresh token, and a replayed one revokes the session', async () => {
    const first = await activeCustomer('01020000001', 'erp-c-30');
    const second = await http().post('/app/v1/auth/refresh').set(as(sf.slug)).send({ refreshToken: first.refreshToken, deviceId: 'device-0001' }).expect(200);
    expect(second.body.refreshToken).not.toBe(first.refreshToken);

    await http().post('/app/v1/auth/refresh').set(as(sf.slug)).send({ refreshToken: first.refreshToken, deviceId: 'device-0001' }).expect(401);
    // The replay killed the whole session: the newest tokens are dead too.
    await http().post('/app/v1/auth/refresh').set(as(sf.slug)).send({ refreshToken: second.body.refreshToken, deviceId: 'device-0001' }).expect(401);
    await http().get('/app/v1/me').set(as(sf.slug)).auth(second.body.accessToken, { type: 'bearer' }).expect(401);
  });

  it('refuses a refresh token from another device', async () => {
    const s = await activeCustomer('01020000002', 'erp-c-31');
    await http().post('/app/v1/auth/refresh').set(as(sf.slug)).send({ refreshToken: s.refreshToken, deviceId: 'device-9999' }).expect(401);
  });

  it('logout revokes the access token at once', async () => {
    const s = await activeCustomer('01020000003', 'erp-c-32');
    await http().post('/app/v1/me/logout').set(as(sf.slug)).auth(s.accessToken, { type: 'bearer' }).expect(204);
    await http().get('/app/v1/me').set(as(sf.slug)).auth(s.accessToken, { type: 'bearer' }).expect(401);
    await http().post('/app/v1/auth/refresh').set(as(sf.slug)).send({ refreshToken: s.refreshToken, deviceId: 'device-0001' }).expect(401);
  });

  it('disabling an account ends its sessions; re-enabling lets it sign in again', async () => {
    const s = await activeCustomer('01020000004', 'erp-c-33');
    await http().post(`/panel/v1/customers/${s.customer.id}/disable`).set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).expect(200);
    await http().get('/app/v1/me').set(as(sf.slug)).auth(s.accessToken, { type: 'bearer' }).expect(401);
    const refused = await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01020000004', password: 'customer-pass', deviceId: 'device-0001' }).expect(403);
    expect(refused.body.code).toBe('disabled');
    await http().post(`/panel/v1/customers/${s.customer.id}/enable`).set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).expect(200);
    await http().post('/app/v1/auth/login').set(as(sf.slug)).send({ phone: '01020000004', password: 'customer-pass', deviceId: 'device-0001' }).expect(200);
  });
});

describe('isolation', () => {
  it('a customer sees and revokes only their own sessions', async () => {
    const a = await activeCustomer('01500000001', 'erp-c-50', 'device-a-01');
    const b = await activeCustomer('01500000002', 'erp-c-51', 'device-b-01');
    const listA = await http().get('/app/v1/me/sessions').set(as(sf.slug)).auth(a.accessToken, { type: 'bearer' }).expect(200);
    expect(listA.body.map((s: { deviceId: string }) => s.deviceId)).toEqual(['device-a-01']);

    const listB = await http().get('/app/v1/me/sessions').set(as(sf.slug)).auth(b.accessToken, { type: 'bearer' }).expect(200);
    await http().delete(`/app/v1/me/sessions/${listB.body[0].id}`).set(as(sf.slug)).auth(a.accessToken, { type: 'bearer' }).expect(404);
    await http().get('/app/v1/me').set(as(sf.slug)).auth(b.accessToken, { type: 'bearer' }).expect(200);
  });

  it('accepts each token only in its own realm and its own client', async () => {
    const c = await activeCustomer('01500000003', 'erp-c-52');
    // A customer token on a panel route, and a staff token on a customer route.
    await http().get('/panel/v1/customers').set(as(sf.slug)).auth(c.accessToken, { type: 'bearer' }).expect(401);
    await http().get('/app/v1/me').set(as(sf.slug)).auth(staffToken, { type: 'bearer' }).expect(401);
    // The right token sent to another client.
    await http().get('/app/v1/me').set(as(other.slug)).auth(c.accessToken, { type: 'bearer' }).expect(401);
    await http().get('/panel/v1/customers').set(as(other.slug)).auth(staffToken, { type: 'bearer' }).expect(401);
    // Same claims signed with another secret (e.g. the ERP's).
    const forged = await new JwtService({ secret: 'some-other-secret-0123456789-abcdefghij' }).signAsync(
      { sub: c.customer.id, tid: sf.id, sid: '00000000-0000-4000-8000-000000000000' },
      { issuer: TOKEN_ISSUER, audience: CUSTOMER_AUDIENCE, expiresIn: 60 },
    );
    await http().get('/app/v1/me').set(as(sf.slug)).auth(forged, { type: 'bearer' }).expect(401);
    await http().get('/app/v1/me').set(as(sf.slug)).expect(401);
  });

  it('an unknown client is not found', async () => {
    await http().post('/app/v1/auth/login').set(as('no-such-client')).send({ phone: '01000000001', password: 'x', deviceId: 'device-0001' }).expect(404);
  });
});
