import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { SalesInvoiceCollectService } from './sales-invoice-collect.service';
import type { SalesInvoicesService } from './sales-invoices.service';
import type { PaymentsReceivedService } from './payments-received.service';

const egp = (minor: number) => Money.fromMinorUnits(minor, 'EGP');
const DB = {} as Kysely<TenantDatabase>;
const ACTOR = { userId: 'u-1', permissions: ['sales.invoices.post', 'sales.payments.post'] };

function make(totalMinor = 10_000) {
  const invoices = {
    getById: jest.fn().mockResolvedValue({ id: 'inv-1', totalAmount: egp(totalMinor) }),
    post: jest.fn(),
  } as unknown as jest.Mocked<SalesInvoicesService>;
  const payments = { create: jest.fn(), post: jest.fn() } as unknown as jest.Mocked<PaymentsReceivedService>;
  return { service: new SalesInvoiceCollectService(invoices, payments), invoices, payments };
}

describe('SalesInvoiceCollectService (collect now, migration 0158 design)', () => {
  it('refuses more than the invoice total, before posting anything', async () => {
    const { service, invoices } = make();
    await expect(service.postAndCollect(DB, 'inv-1', 's', ACTOR, { amount: egp(10_001), paymentMethod: 'cash' })).rejects.toMatchObject({
      code: 'COLLECT_NOW.MORE_THAN_TOTAL',
    });
    expect(invoices.post).not.toHaveBeenCalled();
  });

  it('refuses another currency than the invoice’s', async () => {
    const { service, invoices } = make();
    await expect(
      service.postAndCollect(DB, 'inv-1', 's', ACTOR, { amount: Money.fromMinorUnits(100, 'USD'), paymentMethod: 'cash' }),
    ).rejects.toMatchObject({ code: 'COLLECT_NOW.CURRENCY' });
    expect(invoices.post).not.toHaveBeenCalled();
  });
});
