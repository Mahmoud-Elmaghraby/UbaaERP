import { createHmac } from 'node:crypto';
import { ConnectorError, DEFAULT_PRICE_LIST } from '../connector';
import { UbaaConnector, type FetchLike } from './ubaa-connector';

const SECRET = 'whsec_test_secret_0123456789abcdef';
const CONFIG = { baseUrl: 'https://erp.example/', apiKey: 'ubk_t_k_secret', webhookSecret: SECRET };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = 1_800_000_000_000;

function fakeFetch(routes: Record<string, (url: URL, init: RequestInit) => [number, unknown]>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const impl: FetchLike = async (raw, init) => {
    const url = new URL(raw);
    calls.push({ url, init });
    const route = Object.keys(routes).find((path) => url.pathname.endsWith(path));
    if (!route) return new Response('{}', { status: 404 });
    const [status, body] = routes[route]!(url, init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { impl, calls };
}

const order = { id: ID(9), number: 'SO-0009', externalRef: 'SF-1', status: 'confirmed', invoiced: false, total: { amountMinorUnits: '12000', currency: 'EGP' }, updatedAt: '2026-12-12T10:00:00.000Z' };

function sign(body: string, ts: number, secret = SECRET) {
  return `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
}

describe('UbaaConnector', () => {
  it('sends the key, follows the price cursor and maps the default list to "default"', async () => {
    const { impl, calls } = fakeFetch({
      '/prices': (url) =>
        url.searchParams.get('cursor')
          ? [200, { priceListId: null, currency: 'EGP', prices: [{ productVariantId: ID(2), unitOfMeasureId: null, price: { amountMinorUnits: '50', currency: 'EGP' } }], nextCursor: null }]
          : [200, { priceListId: null, currency: 'EGP', prices: [{ productVariantId: ID(1), unitOfMeasureId: ID(5), price: { amountMinorUnits: '10200', currency: 'EGP' } }], nextCursor: 'c2' }],
    });
    const prices = await new UbaaConnector(CONFIG, impl).syncPrices(DEFAULT_PRICE_LIST);
    expect(prices.map((p) => [p.variantSourceId, p.sourceUnitId, p.price.toMinorUnits().toString()])).toEqual([
      [ID(1), ID(5), '10200'],
      [ID(2), null, '50'],
    ]);
    expect(calls[0]!.url.pathname).toBe('/integration/v1/price-lists/default/prices');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer ubk_t_k_secret');
  });

  it('places an order with the idempotency key and the storefront number as externalRef', async () => {
    const { impl, calls } = fakeFetch({ '/sales-orders': () => [201, { ...order, status: 'draft' }] });
    const placed = await new UbaaConnector(CONFIG, impl).placeOrder(
      { number: 'SF-1', sourceCustomerId: ID(3), branchSourceId: ID(4), notes: null, lines: [{ variantSourceId: ID(1), sourceUnitId: ID(5), quantity: 2, note: null }] },
      'idem-key-123',
    );
    expect(placed).toEqual({ sourceOrderId: ID(9), number: 'SO-0009' });
    const sent = calls[0]!;
    expect((sent.init.headers as Record<string, string>)['Idempotency-Key']).toBe('idem-key-123');
    expect(JSON.parse(sent.init.body as string)).toMatchObject({ customerId: ID(3), branchId: ID(4), externalRef: 'SF-1', lines: [{ quantity: 2 }] });
  });

  it('maps the statement (period passed through, ledger kinds named, unknown kinds as other) and open invoices', async () => {
    const m = (n: number) => ({ amountMinorUnits: String(n), currency: 'EGP' });
    const row = (kind: string, inc: number, dec: number, bal: number) => ({ date: '2026-11-03T00:00:00.000Z', kind, documentId: null, number: `D-${kind}`, reference: null, dueDate: null, increase: m(inc), decrease: m(dec), balance: m(bal) });
    const { impl, calls } = fakeFetch({
      '/statement': () => [
        200,
        {
          partyKind: 'customer', party: { id: ID(3), name: 'Shop', code: 'C1' }, currency: 'EGP', currencies: ['EGP'], from: '2026-11-01', to: '2026-11-30',
          openingBalance: m(1000),
          rows: [row('sales_invoice', 5000, 0, 6000), row('payment_received', 0, 2000, 4000), row('cheque_represented', 100, 0, 4100), row('journal_entry', 0, 0, 4100)],
          totalIncrease: m(5100), totalDecrease: m(2000), closingBalance: m(4100),
        },
      ],
      '/open-invoices': () => [200, [{ id: ID(7), number: 'INV-7', invoiceDate: '2026-11-03', dueDate: '2026-11-10', total: m(5000), outstanding: m(3000), overdueDays: 32 }]],
    });
    const c = new UbaaConnector(CONFIG, impl);
    const s = await c.getStatement(ID(3), { from: '2026-11-01', to: '2026-11-30' });
    expect(calls[0]!.url.pathname).toBe(`/integration/v1/customers/${ID(3)}/statement`);
    expect(calls[0]!.url.search).toBe('?from=2026-11-01&to=2026-11-30');
    expect(s.rows.map((r) => [r.date, r.kind, r.debit.toMinorUnits(), r.credit.toMinorUnits(), r.balance.toMinorUnits()])).toEqual([
      ['2026-11-03', 'invoice', 5000n, 0n, 6000n],
      ['2026-11-03', 'payment', 0n, 2000n, 4000n],
      ['2026-11-03', 'cheque_represented', 100n, 0n, 4100n],
      ['2026-11-03', 'other', 0n, 0n, 4100n],
    ]);
    expect([s.openingBalance.toMinorUnits(), s.closingBalance.toMinorUnits()]).toEqual([1000n, 4100n]);
    const open = await c.listOpenInvoices(ID(3));
    expect(open).toMatchObject([{ number: 'INV-7', dueDate: '2026-11-10', overdueDays: 32 }]);
    expect(open[0]!.outstanding.toMinorUnits()).toBe(3000n);
  });

  it('marks 5xx/429/network failures retryable and 4xx not; a missing customer is null', async () => {
    const down = new UbaaConnector(CONFIG, async () => new Response('oops', { status: 503 }));
    await expect(down.listBranches()).rejects.toMatchObject({ retryable: true });
    const refused = new UbaaConnector(CONFIG, async () => new Response(JSON.stringify({ code: 'INTEGRATION.NO_PRICE' }), { status: 422 }));
    await expect(refused.listBranches()).rejects.toMatchObject({ retryable: false, code: 'INTEGRATION.NO_PRICE' });
    const offline = new UbaaConnector(CONFIG, async () => Promise.reject(new TypeError('fetch failed')));
    await expect(offline.listBranches()).rejects.toBeInstanceOf(ConnectorError);
    const missing = new UbaaConnector(CONFIG, async () => new Response('{}', { status: 404 }));
    await expect(missing.getCustomerContext(ID(3))).resolves.toBeNull();
    const badShape = new UbaaConnector(CONFIG, async () => new Response('[{"id":1}]', { status: 200 }));
    await expect(badShape.listBranches()).rejects.toMatchObject({ code: 'bad_response' });
  });

  describe('verifyWebhook', () => {
    const body = JSON.stringify({ eventId: ID(7), type: 'sales.sales_order.confirmed', occurredAt: '2026-12-12T10:00:00.000Z', salesOrder: order });
    const connector = new UbaaConnector(CONFIG, undefined, () => NOW);
    const ts = NOW / 1000;

    it('accepts a correctly signed, fresh event', () => {
      const event = connector.verifyWebhook({ 'x-ubaa-signature': sign(body, ts) }, Buffer.from(body));
      expect(event).toMatchObject({ eventId: ID(7), type: 'sales.sales_order.confirmed', order: { sourceOrderId: ID(9), state: 'confirmed', invoiced: false } });
    });

    it('refuses a wrong secret, a changed body, an old timestamp or no header', () => {
      expect(connector.verifyWebhook({ 'x-ubaa-signature': sign(body, ts, 'other-secret-xxxxxxxxxxxxxxxx') }, Buffer.from(body))).toBeNull();
      expect(connector.verifyWebhook({ 'x-ubaa-signature': sign(body, ts) }, Buffer.from(body.replace('confirmed"', 'cancelled"')))).toBeNull();
      expect(connector.verifyWebhook({ 'x-ubaa-signature': sign(body, ts - 600) }, Buffer.from(body))).toBeNull();
      expect(connector.verifyWebhook({}, Buffer.from(body))).toBeNull();
    });
  });
});
