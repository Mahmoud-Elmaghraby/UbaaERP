import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Money } from '@erp-platform/shared-kernel';
import { AppModule } from '../../src/app.module';
import { ConnectorRegistry } from '../../src/modules/connectors/connector-registry';
import { FakeConnector } from '../../src/modules/connectors/fake/fake-connector';
import type { ResolvedTenant } from '../../src/shared/tenancy/tenant-resolver.service';

/** The real app with one FakeConnector per client (by schema), created on first use. */
export async function createAppWithFakeConnectors(): Promise<{ app: INestApplication; fakeFor: (schemaName: string) => FakeConnector }> {
  const fakes = new Map<string, FakeConnector>();
  const fakeFor = (schemaName: string) => {
    let fake = fakes.get(schemaName);
    if (!fake) {
      fake = new FakeConnector();
      fakes.set(schemaName, fake);
    }
    return fake;
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ConnectorRegistry)
    .useValue({ forTenant: (tenant: ResolvedTenant) => fakeFor(tenant.schemaName) })
    .compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  await app.init();
  return { app, fakeFor };
}

export const egp = (minor: number) => Money.fromMinorUnits(minor, 'EGP');

/** A source customer the fake knows, with an optional price list. */
export function addSourceCustomer(fake: FakeConnector, id: string, priceListRef: string | null = null, phone: string | null = null) {
  fake.customers.set(id, { sourceCustomerId: id, name: `Customer ${id}`, phone, priceListRef, creditLimit: null, balance: egp(0), minimumOrder: null, credit: { mode: 'off', committed: egp(0), overdueMode: 'off', overdueCount: 0, overdueAmount: egp(0) }, active: true });
}
