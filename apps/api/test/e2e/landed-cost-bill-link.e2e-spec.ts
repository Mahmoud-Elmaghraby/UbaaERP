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
 * A landed cost from a freight bill line (accounting review A2, migration 0169): it credits the account the bill line
 * was debited to, so bill and cost net out; it can't exceed the line; the bill can't be voided under it; and a void
 * reverses the value off stock.
 */
describe('Landed cost linked to its freight bill, and its void (e2e)', () => {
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

  serializeModuleToggles(() => db, [...toggles, 'inventory.landed_costs']);

  async function waitFor<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
    for (let i = 0; i < 40; i += 1) {
      const value = await read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${what} did not happen`);
  }

  it('credits the bill line account, stays within the line, blocks the bill void, and reverses on void', async () => {
    for (const key of toggles) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled: false })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: false }))
        .execute();
    }
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: 'inventory.landed_costs', enabled: true })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
      .execute();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const settings = await request(server).get('/accounting-settings').set(...auth).expect(200);
    const freightAccount = (
      await db
        .selectFrom('chart_of_accounts as a')
        .select('a.id')
        .where('a.account_type', '=', 'expense')
        .where('a.is_group', '=', false)
        .where('a.is_active', '=', true)
        .where('a.id', '!=', settings.body.purchaseExpenseAccountId)
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom('chart_of_accounts as c').select('c.id').whereRef('c.parent_id', '=', 'a.id'))))
        .orderBy('a.code')
        .executeTakeFirstOrThrow()
    ).id;

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد بضاعة وشحن ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = async (code: string, extra: Record<string, unknown>) =>
      (await request(server).post('/products').set(...auth).send({ code: `${code}-${s}`, name: `${code} ${s}`, ...extra }).expect(201)).body
        .variants[0].id as string;
    const freight = await product('FRT', { itemType: 'service' });
    const goods = await product('LCG', {});
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `LC-${s}`, name: `مخزن تكاليف ${s}` }).expect(201);

    // 10 × 10.00 goods + 50.00 freight booked to its own account.
    const created = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        warehouseId: warehouse.body.id,
        directLines: [
          { productVariantId: goods, quantityInvoiced: 10, unitPrice: egp('1000'), taxRuleIds: [] },
          { productVariantId: freight, quantityInvoiced: 1, unitPrice: egp('5000'), taxRuleIds: [], expenseAccountId: freightAccount },
        ],
      })
      .expect(201);
    const invoiceId = created.body.id as string;
    const freightLine = created.body.lines[1].id as string;
    await request(server).post(`/purchase-invoices/${invoiceId}/post`).set(...auth).expect(201);

    const sources = await request(server).get(`/landed-costs/source-lines?purchaseInvoiceId=${invoiceId}`).set(...auth).expect(200);
    expect(sources.body.map((l: { purchaseInvoiceLineId: string; remainingAmount: { amountMinorUnits: string } }) => [l.purchaseInvoiceLineId, l.remainingAmount.amountMinorUnits])).toEqual([[freightLine, '5000']]);

    const movement = await waitFor(
      () =>
        db.selectFrom('stock_movements').select('id').where('product_variant_id', '=', goods).where('movement_type', '=', 'in').executeTakeFirst(),
      'the goods receipt movement',
    );
    const apply = (amount: string) =>
      request(server)
        .post('/landed-costs')
        .set(...auth)
        .send({ totalCost: egp(amount), allocationMethod: 'by_value', stockMovementIds: [movement.id], sourcePurchaseInvoiceLineId: freightLine });

    const tooMuch = await apply('5001');
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.code).toBe('LANDED_COST.EXCEEDS_SOURCE_LINE');

    const applied = await apply('5000');
    expect(applied.status).toBe(201);
    const costId = applied.body.id as string;
    expect(applied.body.sourceInvoice.id).toBe(invoiceId);

    const entryLines = async (sourceType: string) => {
      const entry = await waitFor(
        () =>
          db.selectFrom('journal_entries').select('id').where('source_reference_type', '=', sourceType).where('source_reference_id', '=', costId).executeTakeFirst(),
        `the ${sourceType} entry`,
      );
      return db.selectFrom('journal_entry_lines').select(['account_id', 'debit_amount', 'credit_amount']).where('journal_entry_id', '=', entry.id).execute();
    };
    const appliedLines = await entryLines('inventory_landed_cost');
    // The cost credits the freight line's own account — the bill debited it 50.00, so it nets to zero.
    expect(appliedLines.filter((l) => l.account_id === freightAccount).map((l) => l.credit_amount)).toEqual(['5000']);

    const blocked = await request(server).post(`/purchase-invoices/${invoiceId}/void`).set(...auth).send({ reason: 'تجربة الإلغاء' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('PURCHASE_INVOICE.VOID_HAS_LINKED_LANDED_COST');

    const valueOf = async () =>
      (await db.selectFrom('stock_levels').select('inventory_value_amount').where('product_variant_id', '=', goods).executeTakeFirstOrThrow()).inventory_value_amount;
    expect(await valueOf()).toBe('15000');

    const voided = await request(server).post(`/landed-costs/${costId}/void`).set(...auth).send({ reason: 'فاتورة شحن غلط' }).expect(201);
    expect(voided.body.voided.reason).toBe('فاتورة شحن غلط');
    expect(await valueOf()).toBe('10000');
    const voidLines = await entryLines('inventory_landed_cost_void');
    expect(voidLines.filter((l) => l.account_id === freightAccount).map((l) => l.debit_amount)).toEqual(['5000']);

    const again = await request(server).post(`/landed-costs/${costId}/void`).set(...auth).send({ reason: 'مرة تانية' });
    expect(again.body.code).toBe('LANDED_COST.ALREADY_VOIDED');
    // The line is free again.
    const freed = await request(server).get(`/landed-costs/source-lines?purchaseInvoiceId=${invoiceId}`).set(...auth).expect(200);
    expect(freed.body[0].remainingAmount.amountMinorUnits).toBe('5000');
  });
});
