import { randomUUID } from 'node:crypto';
import { Controller, Patch, Put } from '@nestjs/common';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { sql, type Kysely } from 'kysely';
import { from, lastValueFrom } from 'rxjs';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { AuditChanges, AuditChangesInterceptor } from '../../src/shared/audit/audit-changes.interceptor';
import type { DomainEventPayload } from '../../src/shared/events/domain-event';
import type { TenantConnectionManager } from '../../src/shared/tenancy/tenant-connection-manager';
import { DomainAuditListener } from '../../src/modules/users-permissions/infrastructure/listeners/domain-audit.listener';
import { KyselyAuditLogRepository } from '../../src/modules/users-permissions/infrastructure/persistence/kysely-audit-log.repository';
import { openIntegrationDb, uniqueSuffix } from './tenant-db';

@AuditChanges('sales', 'customer', { table: 'customers' })
@Controller('customers')
class CustomersAuditController {
  @Patch(':id')
  update(): void {}
}

@AuditChanges('sales', 'price_list', {
  table: 'price_lists',
  children: [{ table: 'price_list_items', parentKey: 'price_list_id', key: ['product_id', 'product_variant_id', 'min_quantity'], name: 'item' }],
})
@Controller('price-lists')
class PriceListsAuditController {
  @Put(':id')
  update(): void {}
}

/**
 * Gap #58: what an edit changed, from what to what, with references named; child rows compared one by one; the
 * listener keeps it; and the audit log can't be changed or deleted afterwards.
 */
describe('Audit trail — field-level before / after (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let interceptor: AuditChangesInterceptor;
  let emitted: { name: string; payload: DomainEventPayload }[];

  async function write(controller: object, handler: string, id: string, change: () => Promise<unknown>): Promise<DomainEventPayload | undefined> {
    emitted = [];
    const request = { method: handler === 'update' && controller === CustomersAuditController ? 'PATCH' : 'PUT', params: { id }, body: {}, user: { sub: randomUUID(), schema: 'test' } };
    const context = {
      getClass: () => controller,
      getHandler: () => (controller as { prototype: Record<string, unknown> }).prototype[handler],
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => from(change().then(() => ({ id }))) };
    await lastValueFrom(interceptor.intercept(context, next));
    return emitted[0]?.payload;
  }

  async function rep(name: string): Promise<string> {
    const id = randomUUID();
    await db.insertInto('sales_reps').values({ id, code: `R-${uniqueSuffix()}`, name, phone: null, user_id: null, commission_percentage: null }).execute();
    return id;
  }

  beforeAll(() => {
    db = openIntegrationDb();
    const emitter = { emit: (name: string, payload: DomainEventPayload) => emitted.push({ name, payload }) } as unknown as EventEmitter2;
    interceptor = new AuditChangesInterceptor(new Reflector(), emitter, { getClient: () => db } as unknown as TenantConnectionManager);
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('a customer edit records each changed field, the reps by name, and nothing else', async () => {
    const [ahmed, mona] = [await rep('أحمد'), await rep('منى')];
    const customerId = randomUUID();
    const suffix = uniqueSuffix();
    await db
      .insertInto('customers')
      .values({
        id: customerId, name: `C ${suffix}`, code: `C-${suffix}`, customer_type: 'business', contact_person: null, email: null, phone: null,
        address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: null, notes: null,
        is_active: true, is_system_default: false, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null,
        sales_rep_id: ahmed, credit_limit_amount: '5000',
      })
      .execute();

    const payload = await write(CustomersAuditController, 'update', customerId, () =>
      db.updateTable('customers').set({ sales_rep_id: mona, credit_limit_amount: '10000', updated_at: new Date() }).where('id', '=', customerId).execute(),
    );

    expect(emitted[0]?.name).toBe('audit.sales.customer.updated');
    const fields = payload?.metadata?.fields as { field: string; from: unknown; to: unknown; fromLabel?: string; toLabel?: string }[];
    expect(fields.map((f) => f.field).sort()).toEqual(['credit_limit_amount', 'sales_rep_id']);
    expect(fields.find((f) => f.field === 'sales_rep_id')).toMatchObject({ from: ahmed, to: mona, fromLabel: 'أحمد', toLabel: 'منى' });
    expect(fields.find((f) => f.field === 'credit_limit_amount')).toMatchObject({ to: '10000' });
  });

  it('an edit that changes nothing records nothing', async () => {
    const customerId = (await db.selectFrom('customers').select('id').limit(1).executeTakeFirstOrThrow()).id;
    await write(CustomersAuditController, 'update', customerId, async () => undefined);
    expect(emitted).toEqual([]);
  });

  it('a price-list save records each item price that changed, added or removed, product named', async () => {
    const suffix = uniqueSuffix();
    const unitId = randomUUID();
    await db.insertInto('units_of_measure').values({ id: unitId, name: `pc-${suffix}`, symbol: `p${suffix}`, is_active: true, conversion_factor: '1' }).execute();
    const [chocolate, candy] = [randomUUID(), randomUUID()];
    for (const [id, name] of [[chocolate, `شوكولاتة ${suffix}`], [candy, `حلوى ${suffix}`]] as const) {
      await db.insertInto('products').values({ id, code: `P-${id.slice(0, 8)}`, name, unit_of_measure_id: unitId, tracking_type: 'none', item_type: 'stock', is_active: true, track_variants: false }).execute();
    }
    const listId = randomUUID();
    await db.insertInto('price_lists').values({ id: listId, name: `جملة ${suffix}`, currency: 'EGP', notes: null }).execute();
    await db.insertInto('price_list_items').values({ id: randomUUID(), price_list_id: listId, product_id: chocolate, product_variant_id: null, price_amount: '10' }).execute();

    const payload = await write(PriceListsAuditController, 'update', listId, async () => {
      await db.updateTable('price_list_items').set({ price_amount: '12' }).where('price_list_id', '=', listId).execute();
      await db.insertInto('price_list_items').values({ id: randomUUID(), price_list_id: listId, product_id: candy, product_variant_id: null, price_amount: '3' }).execute();
    });

    const children = payload?.metadata?.children as { change: string; key: { field: string; toLabel?: string }[]; fields: { field: string; from?: unknown; to?: unknown }[] }[];
    const changed = children.find((c) => c.change === 'changed');
    expect(changed?.key.find((k) => k.field === 'product_id')?.toLabel).toBe(`شوكولاتة ${suffix}`);
    expect(changed?.fields).toEqual([expect.objectContaining({ field: 'price_amount', from: expect.stringMatching(/^10/), to: expect.stringMatching(/^12/) })]);
    const added = children.find((c) => c.change === 'added');
    expect(added?.key.find((k) => k.field === 'product_id')?.toLabel).toBe(`حلوى ${suffix}`);
  });

  it('the listener keeps the field changes in the audit row, and the row can never be changed or deleted', async () => {
    const listener = new DomainAuditListener(new KyselyAuditLogRepository(), { getClient: () => db } as unknown as TenantConnectionManager);
    const entityId = randomUUID();
    await listener.handle({
      schema: 'test',
      entityType: 'customer',
      entityId,
      action: 'updated',
      actorUserId: null,
      metadata: { fields: [{ field: 'credit_limit_amount', from: '5000', to: '10000' }] },
      occurredAt: new Date(),
    } satisfies DomainEventPayload);
    const row = await db.selectFrom('audit_logs').select(['id', 'metadata']).where('entity_id', '=', entityId).executeTakeFirstOrThrow();
    expect((row.metadata as { fields: unknown[] }).fields).toEqual([{ field: 'credit_limit_amount', from: '5000', to: '10000' }]);

    await expect(db.updateTable('audit_logs').set({ action: 'tampered' }).where('id', '=', row.id).execute()).rejects.toThrow(/append-only/);
    await expect(db.deleteFrom('audit_logs').where('id', '=', row.id).execute()).rejects.toThrow(/append-only/);
    await expect(sql`TRUNCATE audit_logs`.execute(db)).rejects.toThrow(/append-only/);
  });
});
