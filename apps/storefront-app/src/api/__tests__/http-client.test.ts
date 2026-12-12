import { HttpClient, TENANT_HEADER } from '../http-client';
import { ApiError } from '../api-error';
import { MemoryTokenStore } from '../token-store';
import { z } from 'zod';

const session = (n: number) => ({
  accessToken: `access-${n}`,
  refreshToken: `refresh-token-number-${n}-xxxxxxxx`,
  accessExpiresAt: '2030-01-01T00:00:00.000Z',
  customer: { id: '0b6c2a3e-1d2f-4a5b-8c9d-0e1f2a3b4c5d', name: 'Ali', shopName: null, status: 'active' },
});

const json = (status: number, body: unknown) =>
  new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const tokens = new MemoryTokenStore();
  const calls: { url: string; init: RequestInit }[] = [];
  const expired = jest.fn();
  const client = new HttpClient({
    baseUrl: 'http://api',
    tenant: 'alomda',
    tokens,
    deviceId: async () => 'device-12345678',
    onSessionExpired: expired,
    fetchImpl: async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return handler(String(input), init);
    },
  });
  return { client, tokens, calls, expired };
}

const header = (init: RequestInit, name: string) => (init.headers as Record<string, string>)[name];

describe('HttpClient', () => {
  it('sends the tenant slug and the bearer token, and validates the response', async () => {
    const { client, tokens, calls } = setup(() => json(200, { ok: true }));
    await tokens.save({ accessToken: 'a1', refreshToken: 'r1' });

    const out = await client.get('/app/v1/me', { schema: z.object({ ok: z.boolean() }) });

    expect(out).toEqual({ ok: true });
    expect(header(calls[0].init, TENANT_HEADER)).toBe('alomda');
    expect(header(calls[0].init, 'Authorization')).toBe('Bearer a1');
  });

  it('turns a server refusal into an ApiError with its code', async () => {
    const { client } = setup(() => json(409, { statusCode: 409, code: 'cart_changed' }));
    await expect(client.post('/app/v1/orders', { auth: false })).rejects.toMatchObject({ status: 409, code: 'cart_changed' });
  });

  it('rejects a response that does not match the contract', async () => {
    const { client } = setup(() => json(200, { ok: 'yes' }));
    await expect(client.get('/x', { auth: false, schema: z.object({ ok: z.boolean() }) })).rejects.toMatchObject({
      code: 'bad_response',
    });
  });

  it('reports a network failure as code "network" (status 0)', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });
    const err = await client.get('/x', { auth: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: 'network' });
  });

  it('refreshes once on 401 and retries with the new token', async () => {
    const { client, tokens, calls } = setup((url, init) => {
      if (url.endsWith('/auth/refresh')) return json(200, session(2));
      return header(init, 'Authorization') === 'Bearer access-2' ? json(200, {}) : json(401, { code: 'unauthorized' });
    });
    await tokens.save({ accessToken: 'access-1', refreshToken: 'refresh-1' });

    await client.get('/app/v1/me');

    expect(calls.map((c) => c.url)).toEqual(['http://api/app/v1/me', 'http://api/app/v1/auth/refresh', 'http://api/app/v1/me']);
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ refreshToken: 'refresh-1', deviceId: 'device-12345678' });
    expect(await tokens.load()).toEqual({ accessToken: 'access-2', refreshToken: session(2).refreshToken });
  });

  it('shares one refresh between concurrent 401s, since a refresh token works once', async () => {
    let refreshes = 0;
    const { client, tokens } = setup(async (url, init) => {
      if (url.endsWith('/auth/refresh')) {
        refreshes++;
        await new Promise((r) => setTimeout(r, 5));
        return json(200, session(2));
      }
      return header(init, 'Authorization') === 'Bearer access-2' ? json(200, {}) : json(401, {});
    });
    await tokens.save({ accessToken: 'access-1', refreshToken: 'refresh-1' });

    await Promise.all([client.get('/a'), client.get('/b'), client.get('/c')]);

    expect(refreshes).toBe(1);
  });

  it('clears the session and signals expiry when the refresh is refused', async () => {
    const { client, tokens, expired } = setup((url) =>
      url.endsWith('/auth/refresh') ? json(401, { code: 'invalid_refresh_token' }) : json(401, {}),
    );
    await tokens.save({ accessToken: 'access-1', refreshToken: 'refresh-1' });

    await expect(client.get('/app/v1/me')).rejects.toMatchObject({ status: 401 });
    expect(await tokens.load()).toBeNull();
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('keeps the session when the refresh fails on the network', async () => {
    const { client, tokens, expired } = setup((url) => {
      if (url.endsWith('/auth/refresh')) throw new TypeError('offline');
      return json(401, {});
    });
    await tokens.save({ accessToken: 'access-1', refreshToken: 'refresh-1' });

    await expect(client.get('/app/v1/me')).rejects.toMatchObject({ code: 'network' });
    expect(await tokens.load()).not.toBeNull();
    expect(expired).not.toHaveBeenCalled();
  });
});
