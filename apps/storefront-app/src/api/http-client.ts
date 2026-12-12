import { sfSessionSchema, type SfSessionDto } from '@erp-platform/contracts';
import type { ZodType } from 'zod';
import { ApiError } from './api-error';
import type { TokenStore } from './token-store';

export const TENANT_HEADER = 'x-storefront-tenant';

export interface HttpClientOptions {
  baseUrl: string;
  /** The client's storefront slug (white-label config), sent on every request. */
  tenant: string;
  tokens: TokenStore;
  deviceId: () => Promise<string>;
  /** Called once when the refresh token is refused: the user must sign in again. */
  onSessionExpired?: () => void;
  fetchImpl?: typeof fetch;
}

export interface RequestOptions<T> {
  body?: unknown;
  /** Validates the response with the same contract the server uses; omit for 204. */
  schema?: ZodType<T>;
  /** Default true: send the bearer token and refresh it once on 401. */
  auth?: boolean;
  headers?: Record<string, string>;
}

/**
 * The one HTTP client for `/app/v1`. Refresh tokens rotate and work once (customer-auth.service), so concurrent
 * 401s share a single refresh call instead of each spending the token.
 */
export class HttpClient {
  private refreshing: Promise<boolean> | null = null;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: HttpClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  get<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
    return this.request('GET', path, options);
  }

  post<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
    return this.request('POST', path, options);
  }

  put<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
    return this.request('PUT', path, options);
  }

  delete<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
    return this.request('DELETE', path, options);
  }

  /** Stores a session the auth endpoints returned. */
  async startSession(session: SfSessionDto): Promise<void> {
    await this.opts.tokens.save({ accessToken: session.accessToken, refreshToken: session.refreshToken });
  }

  async endSession(): Promise<void> {
    await this.opts.tokens.clear();
  }

  async request<T>(method: string, path: string, options: RequestOptions<T>): Promise<T> {
    const auth = options.auth ?? true;
    let res = await this.send(method, path, options, auth);
    if (res.status === 401 && auth && (await this.refreshOnce())) {
      res = await this.send(method, path, options, auth);
    }
    return this.read(res, options.schema);
  }

  private async send(method: string, path: string, options: RequestOptions<unknown>, auth: boolean): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json', [TENANT_HEADER]: this.opts.tenant, ...options.headers };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const session = await this.opts.tokens.load();
      if (session) headers.Authorization = `Bearer ${session.accessToken}`;
    }
    try {
      return await this.fetchImpl(`${this.opts.baseUrl}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch (err) {
      throw ApiError.network(err);
    }
  }

  private async read<T>(res: Response, schema?: ZodType<T>): Promise<T> {
    const text = await res.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError(res.status, 'bad_response');
      }
    }
    if (!res.ok) {
      const code = typeof (body as { code?: unknown })?.code === 'string' ? (body as { code: string }).code : `http_${res.status}`;
      throw new ApiError(res.status, code, body);
    }
    if (!schema) return undefined as T;
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new ApiError(res.status, 'bad_response', body);
    return parsed.data;
  }

  private refreshOnce(): Promise<boolean> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<boolean> {
    const session = await this.opts.tokens.load();
    if (!session) return false;
    try {
      const res = await this.send(
        'POST',
        '/app/v1/auth/refresh',
        { body: { refreshToken: session.refreshToken, deviceId: await this.opts.deviceId() } },
        false,
      );
      const next = await this.read(res, sfSessionSchema);
      await this.startSession(next);
      return true;
    } catch (err) {
      // A network failure is not a refusal: keep the session so the next request can try again.
      if (err instanceof ApiError && err.status === 0) throw err;
      await this.opts.tokens.clear();
      this.opts.onSessionExpired?.();
      return false;
    }
  }
}
