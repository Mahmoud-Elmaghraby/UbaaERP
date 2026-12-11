import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { PurchaseInvoicesService } from './purchase-invoices.service';
import type { PurchaseInvoice, PurchaseInvoiceLine } from '../../domain/purchase-invoice.entity';

jest.mock('../../../../shared/persistence/row-locks', () => ({ lockRowsForUpdate: jest.fn() }));
// The closed-period check has its own spec (shared/time/document-date-guard.spec.ts).
jest.mock('../../../../shared/time/document-date-guard', () => ({ assertDocumentDate: jest.fn() }));
// Pulls in Prisma (not generated in unit runs); post() never uses it.
jest.mock('../../../../shared/plans/feature-availability.service', () => ({ FeatureAvailabilityService: class {} }));

const usd = (minor: number) => Money.fromMinorUnits(BigInt(minor), 'USD');

/** PurchaseInvoicesService.post() with everything but the rate lookup stubbed: one USD line, PO confirmed. */
function setup(rate: string | null, invoiceNumber = 'PI-1') {
  const draft: PurchaseInvoice = {
    id: 'inv1',
    branchId: null,
    invoiceNumber,
    supplierInvoiceNumber: null,
    purchaseOrderId: 'po1',
    status: 'draft',
    invoiceDate: '2026-11-01',
    dueDate: null,
    notes: null,
    customFields: {},
    pricesIncludeTax: false,
    currency: 'USD',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const line: PurchaseInvoiceLine = {
    id: 'l1',
    purchaseInvoiceId: 'inv1',
    purchaseOrderLineId: 'pol1',
    productVariantId: 'v1',
    quantityInvoiced: 1,
    unitPrice: usd(10_000),
    netAmount: usd(10_000),
    taxes: [],
    notes: null,
    expenseAccountId: null,
    createdAt: new Date(),
    unitOfMeasureId: null,
    unitFactor: 1,
  };
  const invoices = {
    findById: jest.fn().mockResolvedValue(draft),
    updateStatus: jest.fn().mockImplementation(async () => ({ ...draft, status: 'posted' })),
    setInvoiceNumber: jest.fn(),
  };
  const numbering = { allocateNext: jest.fn().mockResolvedValue({ formatted: 'PI-0042' }) };
  const lines = {
    listByPurchaseInvoiceId: jest.fn().mockResolvedValue([line]),
    sumInvoicedBaseQuantityByPurchaseOrderLineIds: jest.fn().mockResolvedValue({}),
  };
  const orders = { findById: jest.fn().mockResolvedValue({ id: 'po1', status: 'confirmed' }) };
  const orderLines = {
    listByPurchaseOrderId: jest.fn().mockResolvedValue([{ id: 'pol1', quantity: 1, unitFactor: 1 }]),
  };
  const goodsReceipts = {
    listMadeByInvoice: jest.fn().mockResolvedValue([]),
    receivedValueByOrderLine: jest.fn().mockResolvedValue(new Map()),
  };
  const outbox = { write: jest.fn() };
  const service = new PurchaseInvoicesService(
    invoices as never,
    lines as never,
    orders as never,
    orderLines as never,
    {} as never,
    numbering as never,
    {} as never,
    outbox as never,
    {} as never,
    {} as never,
    goodsReceipts as never,
    { orderedLimit: jest.fn().mockResolvedValue((n: number) => n), assert: jest.fn(), check: jest.fn() } as never,
    { get: jest.fn().mockResolvedValue(false) } as never,
  );
  Object.assign(service as unknown as Record<string, unknown>, {
    currencyRates: {
      tenantCurrency: jest.fn().mockResolvedValue('EGP'),
      effectiveRate: jest.fn().mockResolvedValue(rate),
    },
  });
  const trx = { isTransaction: true } as unknown as Kysely<TenantDatabase>;
  return { service, trx, outbox, invoices, numbering };
}

describe('PurchaseInvoicesService.post — exchange rate on the invoice date', () => {
  it('refuses to post a foreign-currency invoice with no rate on its date (nothing reaches the outbox)', async () => {
    const { service, trx, outbox } = setup(null);
    await expect(service.post(trx, 'inv1', 't', null)).rejects.toMatchObject({
      code: 'PURCHASE_INVOICE.EXCHANGE_RATE_MISSING',
      params: { currency: 'USD', tenantCurrency: 'EGP', date: '2026-11-01' },
    });
    expect(outbox.write).not.toHaveBeenCalled();
  });

  it('with a rate: each line carries its net at the invoice rate, and the rate itself', async () => {
    const { service, trx, outbox } = setup('49.1177');
    await service.post(trx, 'inv1', 't', null);
    const metadata = outbox.write.mock.calls[0][2].metadata;
    expect(metadata.exchangeRate).toBe('49.1177');
    expect(metadata.lines[0].ledgerNetAmount).toEqual({ amountMinorUnits: '491177', currency: 'EGP' });
    expect(metadata.priceDifferences).toEqual([]);
  });
});

describe('PurchaseInvoicesService.post — the official number comes at posting (gap #73)', () => {
  it('a draft reference gets the next official number, written to the invoice and the outbox', async () => {
    const { service, trx, outbox, invoices, numbering } = setup('49.1177', 'DRAFT-000007');
    const posted = await service.post(trx, 'inv1', 't', null);
    expect(numbering.allocateNext).toHaveBeenCalledWith(trx, 'purchase_invoice', null);
    expect(invoices.setInvoiceNumber).toHaveBeenCalledWith(trx, 'inv1', 'PI-0042');
    expect(posted.invoiceNumber).toBe('PI-0042');
    expect(outbox.write.mock.calls[0][2].metadata.invoiceNumber).toBe('PI-0042');
  });

  it('a draft made before 0152 keeps the official number it already holds', async () => {
    const { service, trx, outbox, invoices, numbering } = setup('49.1177', 'PI-0003');
    await service.post(trx, 'inv1', 't', null);
    expect(numbering.allocateNext).not.toHaveBeenCalled();
    expect(invoices.setInvoiceNumber).not.toHaveBeenCalled();
    expect(outbox.write.mock.calls[0][2].metadata.invoiceNumber).toBe('PI-0003');
  });
});

describe('PurchaseInvoicesService.update — drafts only, same source (gap #73)', () => {
  const directInput = {
    supplierId: '00000000-0000-4000-8000-000000000001',
    directLines: [{ productVariantId: 'v1', quantityInvoiced: 1, unitPrice: usd(100) }],
  };

  function editSetup(status: 'draft' | 'posted' | 'cancelled', ownOrder: boolean) {
    const invoice = { id: 'inv1', status, purchaseOrderId: 'po1', invoiceNumber: 'DRAFT-000001' };
    const invoices = { findById: jest.fn().mockResolvedValue(invoice) };
    const orders = { findBySourcePurchaseInvoiceId: jest.fn().mockResolvedValue(ownOrder ? { id: 'po1' } : null) };
    const service = new PurchaseInvoicesService(
      invoices as never,
      {} as never,
      orders as never,
      ...(Array.from({ length: 10 }, () => ({}) as never) as [never, never, never, never, never, never, never, never, never, never]),
    );
    const trx = { isTransaction: true } as unknown as Kysely<TenantDatabase>;
    return { service, trx };
  }

  it.each(['posted', 'cancelled'] as const)('refuses a %s invoice', async (status) => {
    const { service, trx } = editSetup(status, true);
    await expect(service.update(trx, 'inv1', directInput, 't')).rejects.toMatchObject({ code: 'PURCHASE_INVOICE.NOT_EDITABLE' });
  });

  it("refuses to move an order's invoice to another order, or to turn it direct", async () => {
    const { service, trx } = editSetup('draft', false);
    await expect(
      service.update(trx, 'inv1', { purchaseOrderId: 'po2', lines: [{ purchaseOrderLineId: 'l', quantityInvoiced: 1 }] }, 't'),
    ).rejects.toMatchObject({ code: 'PURCHASE_INVOICE.SOURCE_CHANGED' });
    await expect(service.update(trx, 'inv1', directInput, 't')).rejects.toMatchObject({ code: 'PURCHASE_INVOICE.SOURCE_CHANGED' });
  });

  it('refuses order lines on a direct invoice', async () => {
    const { service, trx } = editSetup('draft', true);
    await expect(
      service.update(trx, 'inv1', { purchaseOrderId: 'po1', lines: [{ purchaseOrderLineId: 'l', quantityInvoiced: 1 }] }, 't'),
    ).rejects.toMatchObject({ code: 'PURCHASE_INVOICE.SOURCE_CHANGED' });
  });
});
