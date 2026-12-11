import { randomBytes } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { PrismaClient } from '../../src/database/public/prisma-client';
import { createStorefrontTenantClient, type StorefrontTenantDatabase } from '../../src/database/tenant/kysely-client';
import { provisionStorefrontTenant } from '../../src/database/tenant/provisioning.service';

const databaseUrl = process.env.STOREFRONT_DATABASE_URL as string;
const prisma = new PrismaClient();
const schemaName = `sf_test_${randomBytes(4).toString('hex')}`;
let db: Kysely<StorefrontTenantDatabase>;
let branchId: string;
let itemId: string;
let variantId: string;
let unitId: string;

beforeAll(async () => {
  await provisionStorefrontTenant(prisma, databaseUrl, {
    slug: schemaName.replace(/_/g, '-'),
    name: 'core',
    schemaName,
    connectorType: 'ubaa',
  });
  db = createStorefrontTenantClient(databaseUrl, schemaName);
  branchId = (await db.insertInto('branches').values({ source_id: 'b-1', name: 'Main' }).returning('id').executeTakeFirstOrThrow()).id;
  itemId = (
    await db
      .insertInto('catalog_items')
      .values({ source_id: 'p-1', category_source_id: null, name: 'Chocolate', description: null, image_url: null, source_updated_at: null })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  variantId = (
    await db
      .insertInto('catalog_variants')
      .values({ item_id: itemId, source_id: 'v-1', name: 'Chocolate', sku: null, barcode: null })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  unitId = (
    await db
      .insertInto('catalog_units')
      .values({ item_id: itemId, source_unit_id: null, name: 'piece', factor: '1', is_default: true })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
});

afterAll(async () => {
  await sql`DROP SCHEMA IF EXISTS ${sql.id(schemaName)} CASCADE`.execute(db);
  await db.destroy();
  await prisma.storefrontTenant.deleteMany({ where: { schemaName } });
  await prisma.$disconnect();
});

function customer(phone: string, extra: Record<string, unknown> = {}) {
  return {
    phone,
    name: 'Shop owner',
    shop_name: 'Shop',
    origin: 'signup',
    status: 'pending_approval',
    source_customer_id: null,
    price_list_ref: null,
    default_branch_id: null,
    password_hash: 'hash',
    invite_code_hash: null,
    invite_expires_at: null,
    approved_by: null,
    approved_at: null,
    rejected_reason: null,
    locked_until: null,
    ...extra,
  } as never; // the CHECK constraints are what is tested, so loose inputs on purpose
}

describe('storefront core schema (0001)', () => {
  it('never lets an account be active before it is linked to a source customer and a branch', async () => {
    await expect(db.insertInto('customers').values(customer('01000000001', { status: 'active' })).execute()).rejects.toThrow(
      /customers_active_is_linked/,
    );
    await db
      .insertInto('customers')
      .values(customer('01000000002', { status: 'active', source_customer_id: 'c-1', default_branch_id: branchId }))
      .execute();
  });

  it('links one app account per source customer, and one account per phone', async () => {
    await expect(
      db
        .insertInto('customers')
        .values(customer('01000000003', { status: 'active', source_customer_id: 'c-1', default_branch_id: branchId }))
        .execute(),
    ).rejects.toThrow(/customers_source_customer_uq/);
    await expect(db.insertInto('customers').values(customer('01000000002')).execute()).rejects.toThrow(/customers_phone_key/);
  });

  it('keeps one order per customer and idempotency key, and money as integer strings', async () => {
    const customerId = (await db.selectFrom('customers').select('id').where('phone', '=', '01000000002').executeTakeFirstOrThrow()).id;
    const order = (number: string) => ({
      number,
      customer_id: customerId,
      branch_id: branchId,
      idempotency_key: 'key-1',
      status: 'submitted' as const,
      total_minor: '1500',
      currency: 'EGP',
      notes: null,
      source_order_id: null,
      source_order_number: null,
      last_push_error: null,
    });
    const first = await db.insertInto('orders').values(order('APP-1')).returning(['id', 'push_state']).executeTakeFirstOrThrow();
    expect(first.push_state).toBe('pending');
    await expect(db.insertInto('orders').values(order('APP-2')).execute()).rejects.toThrow(/orders_idempotency_uq/);

    await db
      .insertInto('order_lines')
      .values({
        order_id: first.id,
        line_no: 1,
        item_id: itemId,
        variant_id: variantId,
        unit_id: unitId,
        item_name: 'Chocolate',
        unit_name: 'piece',
        quantity: 3,
        unit_price_minor: '500',
        line_total_minor: '1500',
        note: null,
      })
      .execute();
    const line = await db.selectFrom('order_lines').select(['unit_price_minor', 'line_total_minor']).executeTakeFirstOrThrow();
    expect(line).toEqual({ unit_price_minor: '500', line_total_minor: '1500' });
  });

  it('treats the base unit (no source unit) as one unit per item', async () => {
    await expect(
      db.insertInto('catalog_units').values({ item_id: itemId, source_unit_id: null, name: 'piece again', factor: '1' }).execute(),
    ).rejects.toThrow(/catalog_units_item_unit_uq/);
  });

  it('deduplicates webhook events on the source event id', async () => {
    const event = { event_id: 'evt-1', type: 'sales.sales_order.confirmed', payload: JSON.stringify({}), processed_at: null, error: null };
    await db.insertInto('webhook_inbox').values(event).execute();
    const again = await db
      .insertInto('webhook_inbox')
      .values(event)
      .onConflict((oc) => oc.column('event_id').doNothing())
      .executeTakeFirst();
    expect(Number(again.numInsertedOrUpdatedRows)).toBe(0);
  });
});
