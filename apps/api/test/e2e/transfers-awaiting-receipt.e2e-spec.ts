import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';

/**
 * W7 (docs/handover/10-simulation-report.md): dispatched transfers nobody received piled up «in transit». Now:
 *  - GET /stock-transfers/awaiting-receipt counts what the user's warehouses still have to receive (vans aside — the
 *    rep receives his own loads) and how many are late per the inventory setting (migration 0164, default 1 day);
 *  - the paged list flags each late row and filters to the late ones (`late=true`);
 *  - the setting moves the line, and refuses values outside 1–60.
 * Only the transfer headers matter here, so the transfers are written straight to the table.
 */
describe('Transfers awaiting receipt (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const DAY = 86_400_000;

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.updateTable('inventory_settings').set({ transfer_late_after_days: 1 }).execute();
    await db.destroy();
    await app.close();
  });

  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  it('counts the transfers to receive and the late ones, flags and filters them in the list', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
    const warehouse = async (code: string) => {
      const created = await request(server).post('/warehouses').set(...auth).send({ code: `${code}-${s}`, name: `${code} ${s}` }).expect(status(201));
      const location = await db
        .selectFrom('warehouse_locations')
        .select('id')
        .where('warehouse_id', '=', created.body.id)
        .where('code', '=', 'DEFAULT')
        .executeTakeFirstOrThrow();
      return { id: created.body.id as string, locationId: location.id };
    };
    const source = await warehouse('SRC');
    const target = await warehouse('DST');
    const van = await warehouse('VAN');
    await db.updateTable('warehouses').set({ kind: 'van' }).where('id', '=', van.id).execute();

    const before = (await request(server).get('/stock-transfers/awaiting-receipt').set(...auth).expect(status(200))).body;

    const transfer = async (to: { id: string; locationId: string }, transferStatus: string, dispatchedDaysAgo: number) => {
      const id = randomUUID();
      await db
        .insertInto('stock_transfers')
        .values({
          id,
          transfer_number: `TRF-W7-${s}-${id.slice(0, 4)}`,
          status: transferStatus,
          from_warehouse_id: source.id,
          from_location_id: source.locationId,
          to_warehouse_id: to.id,
          to_location_id: to.locationId,
          dispatched_at: new Date(Date.now() - dispatchedDaysAgo * DAY),
          received_at: transferStatus === 'received' ? new Date() : null,
        })
        .execute();
      return id;
    };
    const old = await transfer(target, 'in_transit', 3);
    const fresh = await transfer(target, 'in_transit', 0);
    await transfer(van, 'in_transit', 3); // the rep's own load: not the storekeeper's to receive
    await transfer(target, 'received', 3);

    const after = (await request(server).get('/stock-transfers/awaiting-receipt').set(...auth).expect(status(200))).body;
    expect(after).toEqual({ waiting: before.waiting + 2, late: before.late + 1, lateAfterDays: 1 });

    const page = async (late?: boolean) =>
      (
        await request(server)
          .get('/stock-transfers')
          .query({ limit: 50, offset: 0, toWarehouseId: target.id, ...(late ? { late: 'true' } : {}) })
          .set(...auth)
          .expect(status(200))
      ).body.items as { id: string; status: string; late: boolean }[];
    const all = await page();
    expect(Object.fromEntries(all.filter((row) => row.status === 'in_transit').map((row) => [row.id, row.late]))).toEqual({
      [old]: true,
      [fresh]: false,
    });
    expect(all.find((row) => row.status === 'received')?.late).toBe(false);
    expect((await page(true)).map((row) => row.id)).toEqual([old]);

    // Far branches: five days are normal — the 3-day-old transfer is no longer late.
    await request(server).patch('/inventory-settings').set(...auth).send({ transferLateAfterDays: 5 }).expect(status(200));
    expect(await page(true)).toEqual([]);
    const relaxed = (await request(server).get('/stock-transfers/awaiting-receipt').set(...auth).expect(status(200))).body;
    expect(relaxed).toMatchObject({ waiting: after.waiting, lateAfterDays: 5 });
    expect(relaxed.late).toBeLessThan(after.late);

    await request(server).patch('/inventory-settings').set(...auth).send({ transferLateAfterDays: 0 }).expect(400);
    await request(server).patch('/inventory-settings').set(...auth).send({ transferLateAfterDays: 61 }).expect(400);
    await request(server).patch('/inventory-settings').set(...auth).send({ transferLateAfterDays: 1 }).expect(status(200));
  });

  it('is for the users who receive transfers', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
    const role = await request(server).post('/roles').set(...auth).send({ name: `مسودات ${s}`, permissionKeys: ['inventory.transfers.manage'] }).expect(status(201));
    const email = `w7-${s}@e2e.test`;
    await request(server).post('/users').set(...auth).send({ email, password: 'Password12345', fullName: `w7 ${s}`, roleId: role.body.id }).expect(status(201));
    const clerk = authHeader(await loginAs(app, schema(), email, 'Password12345'));
    await request(server).get('/stock-transfers/awaiting-receipt').set(...clerk).expect(403);
  });
});
