import { randomUUID } from 'node:crypto';
import { DEFAULT_PRICE_LIST } from '../../src/modules/connectors/connector';
import { UbaaConnector } from '../../src/modules/connectors/ubaa/ubaa-connector';

/**
 * Storefront → a real, locally running Ubaa ERP (plan step 11). Needs a tenant with the storefront module on and a
 * key made in its Settings → Integrations, so it runs only when these are set:
 *   UBAA_LIVE_URL=http://localhost:4000  UBAA_LIVE_KEY=ubk_…  (and a customer to order for: UBAA_LIVE_CUSTOMER_QUERY)
 * Places one draft sales order in that tenant.
 */
const url = process.env.UBAA_LIVE_URL;
const key = process.env.UBAA_LIVE_KEY;
const live = url && key ? describe : describe.skip;

live('UbaaConnector against a local Ubaa ERP', () => {
  const connector = new UbaaConnector({ baseUrl: url ?? '', apiKey: key ?? '', webhookSecret: 'unused-in-this-test-xxxxxxxx' });

  it('reads the catalogue, default prices, branches and a customer, then places and reads an order', async () => {
    const me = await connector.whoAmI();
    expect(me.scopes).toEqual(expect.arrayContaining(['catalog:read', 'orders:write']));

    const catalog = await connector.syncCatalog();
    expect(catalog.items.length).toBeGreaterThan(0);
    const prices = await connector.syncPrices(DEFAULT_PRICE_LIST);
    expect(prices.length).toBeGreaterThan(0);
    const priced = prices.find((p) => p.price.toMinorUnits() > 0n)!;
    expect(catalog.items.some((item) => item.variants.some((v) => v.sourceId === priced.variantSourceId))).toBe(true);

    const branch = (await connector.listBranches()).find((b) => b.active)!;
    const [customer] = await connector.searchCustomers(process.env.UBAA_LIVE_CUSTOMER_QUERY ?? 'ا');
    expect(customer).toBeDefined();
    const context = await connector.getCustomerContext(customer!.sourceCustomerId);
    expect(context?.sourceCustomerId).toBe(customer!.sourceCustomerId);

    const number = `SF-LIVE-${randomUUID().slice(0, 8)}`;
    const idem = `live-${randomUUID()}`;
    const order = { number, sourceCustomerId: customer!.sourceCustomerId, branchSourceId: branch.sourceId, notes: 'storefront live test', lines: [{ variantSourceId: priced.variantSourceId, sourceUnitId: priced.sourceUnitId, quantity: 2, note: null }] };
    const placed = await connector.placeOrder(order, idem);
    // The same key again is the same order: a retried push never creates a second one.
    expect(await connector.placeOrder(order, idem)).toEqual(placed);
    const status = await connector.getOrderStatus(placed.sourceOrderId);
    expect(status).toMatchObject({ sourceOrderId: placed.sourceOrderId, number: placed.number, state: 'draft', invoiced: false });
  }, 60_000);
});
