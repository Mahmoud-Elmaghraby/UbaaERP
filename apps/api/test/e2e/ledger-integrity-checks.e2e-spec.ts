import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Kysely } from 'kysely';
import type { LedgerIntegrityReportDto } from '@erp-platform/contracts';
import { createE2eApp } from './app';
import { authHeader, loginAs } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * Accounting review A7: the integrity page checks GRNI against goods received / invoiced and lists
 * posted documents that have no journal entry. A direct purchase invoice for stock receives and bills
 * the goods at once, so GRNI nets out; when its entry goes missing, GRNI is off by exactly the goods'
 * value and the invoice is named as a posted document without an entry.
 */
describe('Ledger integrity: GRNI and documents without an entry (e2e)', () => {
  let app: INestApplication;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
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

  it('flags GRNI and names the purchase invoice whose entry is missing', async () => {
    for (const key of toggles) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled: false })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: false }))
        .execute();
    }
    const owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const report = async () => (await request(server).get('/ledger-integrity').set(...auth).expect(200)).body as LedgerIntegrityReportDto;
    const grniDifference = (r: LedgerIntegrityReportDto) => BigInt(r.rows.find((row) => row.key === 'grni')?.differenceMinorUnits ?? '0');

    const before = await report();
    expect(Array.isArray(before.unpostedDocuments)).toBe(true);

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد فحص ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const goods = (await request(server).post('/products').set(...auth).send({ code: `INT-${s}`, name: `صنف فحص ${s}` }).expect(201)).body.variants[0]
      .id as string;
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `IW-${s}`, name: `مخزن فحص ${s}` }).expect(201);
    const created = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        warehouseId: warehouse.body.id,
        invoiceDate: '2026-12-11',
        directLines: [{ productVariantId: goods, quantityInvoiced: 10, unitPrice: { amountMinorUnits: '1000', currency: 'EGP' }, taxRuleIds: [] }],
      })
      .expect(201);
    const id = created.body.id as string;
    const posted = await request(server).post(`/purchase-invoices/${id}/post`).set(...auth).expect(201);

    const entry = await waitFor(
      () => db.selectFrom('journal_entries').selectAll().where('source_reference_type', '=', 'purchase_invoice').where('source_reference_id', '=', id).executeTakeFirst(),
      'the purchase invoice entry',
    );
    // The receipt credits GRNI, the invoice clears it: once both are in, GRNI is where it was.
    await waitFor(async () => (grniDifference(await report()) === grniDifference(before) ? true : undefined), 'GRNI netting out');
    expect((await report()).unpostedDocuments.some((d) => d.documentId === id)).toBe(false);

    // The invoice's entry goes missing.
    const lines = await db.selectFrom('journal_entry_lines').selectAll().where('journal_entry_id', '=', entry.id).execute();
    await db.deleteFrom('journal_entry_lines').where('journal_entry_id', '=', entry.id).execute();
    await db.deleteFrom('journal_entries').where('id', '=', entry.id).execute();
    try {
      const after = await report();
      // GRNI keeps the receipt's 100.00 credit with nothing billed against it in the books.
      expect(grniDifference(after) - grniDifference(before)).toBe(10_000n);
      expect(after.rows.find((row) => row.key === 'grni')?.subledgerMinorUnits).toBe(before.rows.find((row) => row.key === 'grni')?.subledgerMinorUnits);
      expect(after.unpostedDocuments.find((d) => d.documentId === id)).toEqual({
        documentType: 'purchase_invoice',
        documentId: id,
        number: posted.body.invoiceNumber,
        date: '2026-12-11',
        outboxStatus: 'processed',
        outboxError: null,
      });
    } finally {
      await db.insertInto('journal_entries').values(entry).execute();
      if (lines.length) await db.insertInto('journal_entry_lines').values(lines).execute();
    }
    expect(grniDifference(await report())).toBe(grniDifference(before));
  });
});
