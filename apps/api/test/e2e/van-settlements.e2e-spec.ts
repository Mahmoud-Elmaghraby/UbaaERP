import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { sql, type Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * The rep's van, part 3 (migration 0159): the rep's settlement (VS-). The rep counts his van and his cash; a
 * supervisor approves: the stock difference is adjusted on the van and charged to the rep at the selling price,
 * the cash is handed over to the main box, the cash shortage joins the same loan, the counted stock is unloaded
 * on the transfer cycle, Accounting posts one entry and HR records the loan. A void mirrors it all while the
 * unload is still on its way; once received, the settlement stays.
 */
describe('Rep vans: the rep\'s settlement (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['sales.reps', 'sales.vans', 'hr', 'sales.sales_orders', 'sales.deliveries'];

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    // Created by this app first (another process's outbox worker could create it with an older mapping list).
    await request(app.getHttpServer()).get('/accounting-settings').set(...authHeader(owner)).expect(200);
    await db
      .updateTable('accounting_settings')
      .set({ other_income_account_id: db.selectFrom('chart_of_accounts').select('id').where('code', '=', '44').limit(1) })
      .where('other_income_account_id', 'is', null)
      .execute();
  });

  afterAll(async () => {
    await db.deleteFrom('app_settings').where('key', 'in', ['sales.vanUnloadDaily', 'sales.vanShortagePrice']).execute();
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, toggleKeys);
  beforeEach(async () => {
    for (const key of toggleKeys) await setToggle(key, true);
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function setToggle(key: string, enabled: boolean): Promise<void> {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: key, enabled })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
      .execute();
  }

  async function setSetting(key: string, value: unknown): Promise<void> {
    await db
      .insertInto('app_settings')
      .values({ key, value: JSON.stringify(value), updated_by: null })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(value), updated_at: sql`now()` }))
      .execute();
  }

  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  async function waitForProcessed(eventType: string, entityId: string): Promise<void> {
    for (let i = 0; i < 60; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} for ${entityId} was not processed`);
  }

  async function onHand(variantId: string, warehouseId: string): Promise<Record<string, number>> {
    const rows = await db
      .selectFrom('stock_levels as l')
      .innerJoin('warehouse_locations as w', 'w.id', 'l.location_id')
      .select(['w.code', 'l.quantity_on_hand'])
      .where('l.product_variant_id', '=', variantId)
      .where('w.warehouse_id', '=', warehouseId)
      .execute();
    return Object.fromEntries(rows.filter((r) => Number(r.quantity_on_hand) !== 0).map((r) => [r.code, Number(r.quantity_on_hand)]));
  }

  async function balance(treasuryId: string): Promise<number> {
    const res = await request(app.getHttpServer()).get(`/treasuries/${treasuryId}/statement`).set(...authHeader(owner)).expect(status(200));
    return Number(res.body.closingBalanceMinorUnits ?? res.body.closingBalance?.amountMinorUnits);
  }

  it('count → approve (shortage on the rep at the selling price, hand-over, unload) → void; a received unload blocks the void', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await setSetting('sales.vanUnloadDaily', false);
    await setSetting('sales.vanShortagePrice', 'selling');
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;

    const main = await request(server).post('/warehouses').set(...auth).send({ code: `TM-${s}`, name: `رئيسي تسوية ${s}` }).expect(status(201));
    const van = await request(server)
      .post('/warehouses')
      .set(...auth)
      .send({ code: `TV-${s}`, name: `عربية تسوية ${s}`, kind: 'van', loadFromWarehouseId: main.body.id })
      .expect(status(201));
    const product = await request(server).post('/products').set(...auth).send({ code: `TP-${s}`, name: `كاراميل ${s}`, salePrice: egp('2000') }).expect(status(201));
    const variantId = product.body.variants[0].id as string;
    await request(server)
      .post('/stock/movements')
      .set(...auth)
      .send({ productVariantId: variantId, locationId: main.body.defaultLocation.id, movementType: 'in', quantity: 30, unitCost: egp('1000') })
      .expect(status(201));
    const newBox = async (code: string, name: string) =>
      (await request(server).post('/treasuries').set(...auth).send({ code, name, kind: 'cash', currency: 'EGP', branchId: hq }).expect(status(201))).body.id as string;
    const repBox = await newBox(`TRB-${s}`, `عهدة مندوب تسوية ${s}`);
    const mainBox = await newBox(`TMB-${s}`, `خزنة استلام ${s}`);

    // The rep: an employee, holding the van, with his own box. He even holds the approve key — still can't approve his own.
    const department = (await request(server).post('/hr/departments').set(...auth).send({ name: `توزيع ${s}` }).expect(status(201))).body.id as string;
    const employee = (
      await request(server)
        .post('/hr/employees')
        .set(...auth)
        .send({ fullName: `مندوب عربية ${s}`, hireDate: '2020-01-01', departmentId: department, attendanceTracked: false })
        .expect(status(201))
    ).body.id as string;
    const role = await request(server)
      .post('/roles')
      .set(...auth)
      .send({
        name: `مندوب تسوية ${s}`,
        permissionKeys: ['sales.view', 'sales.create', 'sales.invoices.post', 'sales.payments.post', 'inventory.products.view', 'inventory.van.use', 'inventory.van_settlements.approve'],
      })
      .expect(201);
    const email = `settle-rep-${s}@e2e.test`;
    const repUser = await request(server)
      .post('/users')
      .set(...auth)
      .send({ email, password: 'Password12345', fullName: `مندوب تسوية ${s}`, roleId: role.body.id })
      .expect(201);
    await request(server)
      .put(`/users/${repUser.body.id}/treasury-access`)
      .set(...auth)
      .send({ treasuries: [{ treasuryId: repBox, canDeposit: true, canWithdraw: false }], defaultTreasuryId: repBox })
      .expect(status(200));
    const rep = await request(server)
      .post('/sales-reps')
      .set(...auth)
      .send({ code: `TR-${s}`, name: `مندوب تسوية ${s}`, userId: repUser.body.id, employeeId: employee, vanWarehouseId: van.body.id })
      .expect(status(201));
    const customer = await request(server).post('/customers').set(...auth).send({ name: `محل ${s}`, defaultCurrency: 'EGP', salesRepId: rep.body.id }).expect(status(201));

    // Load 20, sell 5 at 20.00 collecting 60.00 into his box.
    const load = await request(server)
      .post('/van-loads')
      .set(...auth)
      .send({ vanWarehouseId: van.body.id, lines: [{ productVariantId: variantId, quantity: 20 }] })
      .expect(status(201));
    await request(server).post(`/stock-transfers/${load.body.id}/dispatch`).set(...auth).expect(status(201));
    await request(server).post(`/van-loads/${load.body.id}/receive`).set(...auth).send({}).expect(status(201));
    const repAuth = authHeader(await loginAs(app, schema(), email, 'Password12345'));
    const invoice = await request(server)
      .post('/sales-invoices')
      .set(...repAuth)
      .send({ customerId: customer.body.id, directLines: [{ productVariantId: variantId, quantity: 5, unitPrice: egp('2000'), taxRuleIds: [] }] })
      .expect(status(201));
    await request(server)
      .post(`/sales-invoices/${invoice.body.id}/post`)
      .set(...repAuth)
      .send({ collect: { amount: egp('6000'), paymentMethod: 'cash' } })
      .expect(status(201));
    const delivery = await db.selectFrom('deliveries').select('id').where('source_sales_invoice_id', '=', invoice.body.id).executeTakeFirstOrThrow();
    await waitForProcessed('sales.delivery.confirmed', delivery.id);
    expect(await onHand(variantId, van.body.id)).toEqual({ DEFAULT: 15 });

    // The rep opens his settlement: the snapshot.
    const created = await request(server).post('/van-settlements').set(...repAuth).send({}).expect(status(201));
    const id = created.body.id as string;
    expect(created.body).toMatchObject({
      status: 'draft',
      vanWarehouseId: van.body.id,
      salesRepId: rep.body.id,
      employeeId: employee,
      cashTreasuryId: repBox,
      cashExpectedMinorUnits: '6000',
      cashCollectionsMinorUnits: '6000',
      cashOpeningMinorUnits: '0',
    });
    expect(created.body.number).toMatch(/^VS-/);
    expect(created.body.lines).toHaveLength(1);
    expect(created.body.lines[0]).toMatchObject({ productVariantId: variantId, opening: 0, loaded: 20, sold: 5, expected: 15, counted: null });
    const again = await request(server).post('/van-settlements').set(...repAuth).send({}).expect(422);
    expect(again.body.code).toBe('VAN_SETTLEMENT.ALREADY_OPEN');
    const review = await request(server).get(`/van-settlements/${id}/review`).set(...repAuth).expect(status(200));
    expect(review.body.creditByCustomer).toEqual([expect.objectContaining({ customerId: customer.body.id, invoiceCount: 1, unpaidMinorUnits: '4000' })]);

    // He counts 13 (2 short), unloads 10, counts 50.00 cash (10.00 short) — the whole count handed over.
    const lineId = created.body.lines[0].id as string;
    const notYet = await request(server).post(`/van-settlements/${id}/approve`).set(...auth).send({}).expect(422);
    expect(notYet.body.code).toBe('VAN_SETTLEMENT.UNCOUNTED');
    const counted = await request(server)
      .patch(`/van-settlements/${id}`)
      .set(...repAuth)
      .send({ lines: [{ id: lineId, counted: 13, unload: 10 }], cashCountedMinorUnits: '5000' })
      .expect(status(200));
    expect(counted.body).toMatchObject({ cashCountedMinorUnits: '5000', handOverMinorUnits: '5000' });
    const tooMuch = await request(server).patch(`/van-settlements/${id}`).set(...repAuth).send({ handOverMinorUnits: '5001' }).expect(422);
    expect(tooMuch.body.code).toBe('VAN_SETTLEMENT.HAND_OVER_ABOVE_COUNT');

    // Never his own approval.
    const self = await request(server).post(`/van-settlements/${id}/approve`).set(...repAuth).send({}).expect(422);
    expect(self.body.code).toBe('VAN_SETTLEMENT.SELF_APPROVAL');

    // The supervisor approves: both shortages on the rep, in two installments.
    const approved = await request(server)
      .post(`/van-settlements/${id}/approve`)
      .set(...auth)
      .send({ handOverTreasuryId: mainBox, cashTreatment: 'rep', stockTreatment: 'rep', loanInstallments: 2 })
      .expect(status(201));
    expect(approved.body).toMatchObject({
      status: 'approved',
      stockShortageCostMinorUnits: '2000',
      stockShortageChargeMinorUnits: '4000',
      stockPriceBasis: 'selling',
      loanMinorUnits: '5000',
      handOverTreasuryId: mainBox,
    });
    expect(approved.body.unloadTransferId).toBeTruthy();
    expect(approved.body.lines[0]).toMatchObject({ differenceCostMinorUnits: '-2000', differenceChargeMinorUnits: '4000', unload: 10 });
    expect(await onHand(variantId, van.body.id)).toEqual({ DEFAULT: 3 });
    expect(await balance(repBox)).toBe(0);
    expect(await balance(mainBox)).toBe(5000);

    // Accounting: one entry. HR: one loan of 50.00 in two installments, no treasury.
    await waitForProcessed('inventory.van_settlement.approved', id);
    await waitForProcessed('inventory.van_settlement.charged_to_rep', id);
    const entry = await db
      .selectFrom('journal_entries as e')
      .innerJoin('journal_entry_lines as l', 'l.journal_entry_id', 'e.id')
      .innerJoin('chart_of_accounts as a', 'a.id', 'l.account_id')
      .select(['a.code', 'l.debit_amount', 'l.credit_amount', 'l.employee_id'])
      .where('e.source_reference_type', '=', 'van_settlement')
      .where('e.source_reference_id', '=', id)
      .execute();
    const byCode = (code: string) => entry.filter((l) => l.code === code);
    expect(byCode('117')).toEqual([expect.objectContaining({ debit_amount: '5000', credit_amount: '0' })]);
    expect(byCode('44')).toEqual([expect.objectContaining({ debit_amount: '0', credit_amount: '2000' })]);
    const totals = entry.reduce((t, l) => ({ d: t.d + Number(l.debit_amount), c: t.c + Number(l.credit_amount) }), { d: 0, c: 0 });
    expect(totals.d).toBe(totals.c);
    const loan = await db.selectFrom('hr_loans').select(['id', 'amount_minor', 'status', 'treasury_id', 'employee_id']).where('van_settlement_id', '=', id).executeTakeFirstOrThrow();
    expect(loan).toMatchObject({ amount_minor: '5000', status: 'active', treasury_id: null, employee_id: employee });
    const installments = await db.selectFrom('hr_loan_installments').select('amount_minor').where('loan_id', '=', loan.id).execute();
    expect(installments.map((i) => i.amount_minor)).toEqual(['2500', '2500']);
    // HR can't void it on its own.
    const hrVoid = await request(server).post(`/hr/loans/${loan.id}/void`).set(...auth).send({ reason: 'تجربة إلغاء السلفة' }).expect(422);
    expect(hrVoid.body.code).toBe('HR_LOAN.FROM_SETTLEMENT');

    // The next settlement starts where this one ended.
    const next = await request(server).post('/van-settlements').set(...repAuth).send({}).expect(status(201));
    expect(next.body.lines[0]).toMatchObject({ opening: 15, transferredOut: 10, adjusted: -2, expected: 3 });
    expect(next.body).toMatchObject({ cashOpeningMinorUnits: '6000', cashHandedOverMinorUnits: '6000', cashExpectedMinorUnits: '0' });
    await request(server).delete(`/van-settlements/${next.body.id}`).set(...repAuth).expect(204);

    // Void while the unload is on its way: everything goes back.
    const voided = await request(server).post(`/van-settlements/${id}/void`).set(...auth).send({ reason: 'عد غلط' }).expect(status(201));
    expect(voided.body.status).toBe('voided');
    expect(await onHand(variantId, van.body.id)).toEqual({ DEFAULT: 15 });
    expect(await balance(repBox)).toBe(6000);
    expect(await balance(mainBox)).toBe(0);
    await waitForProcessed('inventory.van_settlement.voided', id);
    await waitForProcessed('inventory.van_settlement.loan_withdrawn', id);
    const mirror = await db
      .selectFrom('journal_entries')
      .select('id')
      .where('source_reference_type', '=', 'van_settlement:void')
      .where('source_reference_id', '=', id)
      .execute();
    expect(mirror).toHaveLength(1);
    expect((await db.selectFrom('hr_loans').select('status').where('id', '=', loan.id).executeTakeFirstOrThrow()).status).toBe('voided');

    // «Unload every day»: everything counted goes back; once the storekeeper received it, no void.
    await setSetting('sales.vanUnloadDaily', true);
    const daily = await request(server).post('/van-settlements').set(...repAuth).send({}).expect(status(201));
    await request(server)
      .patch(`/van-settlements/${daily.body.id}`)
      .set(...repAuth)
      .send({ lines: daily.body.lines.map((l: { id: string; expected: number }) => ({ id: l.id, counted: l.expected })), cashCountedMinorUnits: '6000' })
      .expect(status(200));
    const dailyApproved = await request(server)
      .post(`/van-settlements/${daily.body.id}/approve`)
      .set(...auth)
      .send({ handOverTreasuryId: mainBox })
      .expect(status(201));
    expect(dailyApproved.body).toMatchObject({ loanMinorUnits: '0', cashTreatment: null, stockTreatment: null });
    expect(await onHand(variantId, van.body.id)).toEqual({});
    await request(server).post(`/stock-transfers/${dailyApproved.body.unloadTransferId}/receive`).set(...auth).send({}).expect(status(201));
    const blocked = await request(server).post(`/van-settlements/${daily.body.id}/void`).set(...auth).send({ reason: 'تجربة إلغاء التسوية' }).expect(422);
    expect(blocked.body.code).toBe('VAN_SETTLEMENT.UNLOAD_RECEIVED');
    // Today's day is settled: loading again is allowed.
    await request(server)
      .post('/van-loads')
      .set(...auth)
      .send({ vanWarehouseId: van.body.id, lines: [{ productVariantId: variantId, quantity: 1 }] })
      .expect(status(201));
  });

  it('waits while a sale from the van has not reached its stock yet (no false shortage on the rep)', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await setSetting('sales.vanUnloadDaily', false);
    const van = await request(server).post('/warehouses').set(...auth).send({ code: `PV-${s}`, name: `عربية معلقة ${s}`, kind: 'van' }).expect(status(201));
    await request(server).post('/sales-reps').set(...auth).send({ code: `PG-${s}`, name: `مندوب معلق ${s}`, vanWarehouseId: van.body.id }).expect(status(201));
    // A confirmed delivery from the van whose stock movement the outbox has not applied yet (held back here).
    const pendingId = (
      await db
        .insertInto('outbox_events')
        .values({
          id: sql<string>`gen_random_uuid()`,
          event_type: 'sales.delivery.confirmed',
          payload: JSON.stringify({ entityType: 'delivery', entityId: van.body.id, metadata: { warehouseId: van.body.id, lines: [] } }),
          status: 'pending',
          attempts: 0,
          last_error: null,
          processed_at: null,
          claimed_at: null,
          next_attempt_at: new Date(Date.now() + 3_600_000),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    try {
      const refused = await request(server).post('/van-settlements').set(...auth).send({ vanWarehouseId: van.body.id }).expect(422);
      expect(refused.body.code).toBe('VAN_SETTLEMENT.STOCK_PENDING');
    } finally {
      await db.deleteFrom('outbox_events').where('id', '=', pendingId).execute();
    }
    await request(server).post('/van-settlements').set(...auth).send({ vanWarehouseId: van.body.id }).expect(status(201));
  });

  it('an outside agent can\'t be charged a loan, and a rep only reaches his own van\'s settlements', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await setSetting('sales.vanUnloadDaily', false);
    const van = await request(server).post('/warehouses').set(...auth).send({ code: `AV-${s}`, name: `عربية وكيل ${s}`, kind: 'van' }).expect(status(201));
    const product = await request(server).post('/products').set(...auth).send({ code: `AP-${s}`, name: `لبان ${s}` }).expect(status(201));
    const variantId = product.body.variants[0].id as string;
    await request(server)
      .post('/stock/movements')
      .set(...auth)
      .send({ productVariantId: variantId, locationId: van.body.defaultLocation.id, movementType: 'in', quantity: 4, unitCost: egp('300') })
      .expect(status(201));
    await request(server).post('/sales-reps').set(...auth).send({ code: `AG-${s}`, name: `وكيل ${s}`, vanWarehouseId: van.body.id }).expect(status(201));

    const created = await request(server).post('/van-settlements').set(...auth).send({ vanWarehouseId: van.body.id }).expect(status(201));
    expect(created.body).toMatchObject({ employeeId: null, cashTreasuryId: null });
    await request(server)
      .patch(`/van-settlements/${created.body.id}`)
      .set(...auth)
      .send({ lines: [{ id: created.body.lines[0].id, counted: 3 }] })
      .expect(status(200));
    const refused = await request(server).post(`/van-settlements/${created.body.id}/approve`).set(...auth).send({ stockTreatment: 'rep' }).expect(422);
    expect(refused.body.code).toBe('VAN_SETTLEMENT.REP_NOT_EMPLOYEE');

    // Another rep's settlement does not exist for a van rep.
    const role = await request(server).post('/roles').set(...auth).send({ name: `عربية أخرى ${s}`, permissionKeys: ['inventory.van.use'] }).expect(201);
    const email = `other-van-${s}@e2e.test`;
    await request(server).post('/users').set(...auth).send({ email, password: 'Password12345', fullName: `آخر ${s}`, roleId: role.body.id }).expect(201);
    const otherAuth = authHeader(await loginAs(app, schema(), email, 'Password12345'));
    await request(server).get(`/van-settlements/${created.body.id}`).set(...otherAuth).expect(404);

    // Expense by default for an agent: Dr the van-shortage reason / Cr inventory.
    const approved = await request(server).post(`/van-settlements/${created.body.id}/approve`).set(...auth).send({}).expect(status(201));
    expect(approved.body).toMatchObject({ stockTreatment: 'expense', loanMinorUnits: '0', stockShortageCostMinorUnits: '300' });
    expect(await onHand(variantId, van.body.id)).toEqual({ DEFAULT: 3 });
  });
});
