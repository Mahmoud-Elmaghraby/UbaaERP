/**
 * The simulation's HTTP client: like the demo seed's, everything goes through the real API. One client per simulated
 * person (owner, accountants, reps). It logs in again when its token expired (the simulated clock jumps days), waits on
 * throttling, and times every call by route so slow screens show up in the report.
 */
export interface CallStat {
  count: number;
  totalMs: number;
  maxMs: number;
}

export class SimApiError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${method} ${path} → ${status}: ${body.slice(0, 600)}`);
  }

  /** The API's error code (e.g. 'SALES_LIMITS.CREDIT_LIMIT'), when it sent one. */
  get code(): string | null {
    try {
      return (JSON.parse(this.body) as { code?: string }).code ?? null;
    } catch {
      return null;
    }
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export class SimApiClient {
  private token: string | null = null;

  constructor(
    readonly label: string,
    private readonly baseUrl: string,
    private readonly schema: string,
    private readonly email: string,
    private readonly password: string,
    private readonly stats: Map<string, CallStat>,
  ) {}

  async login(): Promise<void> {
    this.token = null;
    const res = (await this.raw('POST', '/auth/login', { email: this.email, password: this.password }, false)) as { accessToken?: string };
    if (!res.accessToken) throw new Error(`Login of ${this.email} returned no token (MFA on?).`);
    this.token = res.accessToken;
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.raw('GET', path) as Promise<T>;
  }
  post<T = unknown>(path: string, body?: unknown): Promise<T> {
    return this.raw('POST', path, body ?? {}) as Promise<T>;
  }
  patch<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.raw('PATCH', path, body) as Promise<T>;
  }
  put<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.raw('PUT', path, body) as Promise<T>;
  }
  delete<T = unknown>(path: string): Promise<T> {
    return this.raw('DELETE', path) as Promise<T>;
  }

  private async raw(method: string, path: string, body?: unknown, relogin = true): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      const headers: Record<string, string> = { 'x-tenant-schema': this.schema };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      const started = Date.now();
      const res = await fetch(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      this.record(method, path, Date.now() - started);
      if (res.ok) return text ? JSON.parse(text) : null;
      if (res.status === 401 && relogin && attempt === 1) {
        await this.login();
        continue;
      }
      if (res.status === 429 && attempt < 20) {
        await new Promise((r) => setTimeout(r, Math.min(10_000, 500 * attempt)));
        continue;
      }
      throw new SimApiError(method, path, res.status, text);
    }
  }

  private record(method: string, path: string, ms: number): void {
    const key = `${method} ${path.split('?')[0]!.replace(UUID, ':id')}`;
    const s = this.stats.get(key) ?? { count: 0, totalMs: 0, maxMs: 0 };
    s.count += 1;
    s.totalMs += ms;
    s.maxMs = Math.max(s.maxMs, ms);
    this.stats.set(key, s);
  }
}
