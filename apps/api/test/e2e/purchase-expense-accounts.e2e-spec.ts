import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * The expense account of a non-stock purchase line (accounting review A3, migration 0168): a service line goes to
 * its own account, else its item category's, else the purchase-expense default; a stock line can't take one (it
 * goes to inventory on receipt); and the posted invoice's entry shows exactly that split.
 */
describe('Purchase expense account per service line (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggles = ['purchases.purchase_orders', 'purchases.goods_receipts'];

  beforeAll(async () => {
    app = await createE2eApp();
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, toggles);

  async function waitFor<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
    for (let i = 0; i < 40; i += 1) {
      const value = await read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${what} did not happen`);
  }

  it("posts each service line to its own account, else its category's, else the default; refuses one on a stock item", async () => {
    // Direct invoicing (no orders, no receipts) — as at a distributor.
    for (const key of toggles) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled: false })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: false }))
        .execute();
    }
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const settings = await request(server).get('/accounting-settings').set(...auth).expect(200);
    const defaultExpense = settings.body.purchaseExpenseAccountId as string;

    // Two postable expense leaves other than the default.
    const leaves = await db
      .selectFrom('chart_of_accounts as a')
      .select('a.id')
      .where('a.account_type', '=', 'expense')
      .where('a.is_group', '=', false)
      .where('a.is_active', '=', true)
      .where('a.id', '!=', defaultExpense)
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('chart_of_accounts as c').select('c.id').whereRef('c.parent_id', '=', 'a.id'))))
      .orderBy('a.code')
      .limit(2)
      .execute();
    expect(leaves).toHaveLength(2);
    const [electricity, maintenance] = leaves.map((row) => row.id) as [string, string];

    // A category with its own purchase-expense account; a revenue account is refused there.
    const revenue = await db.selectFrom('chart_of_accounts').select('id').where('account_type', '=', 'revenue').where('is_group', '=', false).executeTakeFirstOrThrow();
    const wrong = await request(server).post('/product-categories').set(...auth).send({ name: `صيانة خطأ ${s}`, purchaseExpenseAccountId: revenue.id });
    expect(wrong.status).toBe(422);
    const category = await request(server)
      .post('/product-categories')
      .set(...auth)
      .send({ name: `صيانة ${s}`, purchaseExpenseAccountId: maintenance })
      .expect(201);
    expect(category.body.purchaseExpenseAccountId).toBe(maintenance);

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد خدمات ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = async (code: string, extra: Record<string, unknown>) =>
      (await request(server).post('/products').set(...auth).send({ code: `${code}-${s}`, name: `${code} ${s}`, ...extra }).expect(201)).body
        .variants[0].id as string;
    const power = await product('PWR', { itemType: 'service' });
    const repair = await product('REP', { itemType: 'service', categoryId: category.body.id });
    const cleaning = await product('CLN', { itemType: 'service' });
    const goods = await product('GDS', {});
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `PW-${s}`, name: `مخزن خدمات ${s}` }).expect(201);

    // A stock line can't carry an expense account.
    const refused = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        warehouseId: warehouse.body.id,
        directLines: [{ productVariantId: goods, quantityInvoiced: 1, unitPrice: egp('1000'), taxRuleIds: [], expenseAccountId: electricity }],
      });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('PURCHASE_INVOICE.EXPENSE_ACCOUNT_ON_STOCK_ITEM');

    // 300.00 electricity (own account) + 200.00 repair (its category's) + 150.00 cleaning (default) + 10 × 10.00 goods.
    const created = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        warehouseId: warehouse.body.id,
        invoiceDate: '2026-12-11',
        directLines: [
          { productVariantId: power, quantityInvoiced: 1, unitPrice: egp('30000'), taxRuleIds: [], expenseAccountId: electricity },
          { productVariantId: repair, quantityInvoiced: 1, unitPrice: egp('20000'), taxRuleIds: [] },
          { productVariantId: cleaning, quantityInvoiced: 1, unitPrice: egp('15000'), taxRuleIds: [] },
          { productVariantId: goods, quantityInvoiced: 10, unitPrice: egp('1000'), taxRuleIds: [] },
        ],
      });
    expect({ status: created.status, body: created.status === 201 ? null : created.body }).toEqual({ status: 201, body: null });
    const id = created.body.id as string;
    expect(created.body.lines.map((line: { expenseAccountId: string | null }) => line.expenseAccountId)).toEqual([electricity, null, null, null]);

    await request(server).post(`/purchase-invoices/${id}/post`).set(...auth).expect(201);

    const entry = await waitFor(
      () =>
        db
          .selectFrom('journal_entries')
          .select('id')
          .where('source_reference_type', '=', 'purchase_invoice')
          .where('source_reference_id', '=', id)
          .executeTakeFirst(),
      'the purchase invoice entry',
    );
    const lines = await db
      .selectFrom('journal_entry_lines')
      .select(['account_id', 'debit_amount', 'credit_amount'])
      .where('journal_entry_id', '=', entry.id)
      .execute();
    const debitOn = (accountId: string) => lines.filter((line) => line.account_id === accountId).map((line) => line.debit_amount);
    expect(debitOn(electricity)).toEqual(['30000']);
    expect(debitOn(maintenance)).toEqual(['20000']);
    expect(debitOn(defaultExpense)).toEqual(['15000']);
    expect(debitOn(settings.body.grniAccountId)).toEqual(['10000']);
    expect(lines.filter((line) => line.account_id === settings.body.accountsPayableAccountId).map((line) => line.credit_amount)).toEqual(['75000']);
  });
});
