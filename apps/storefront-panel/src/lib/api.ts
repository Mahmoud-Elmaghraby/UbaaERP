import i18n from '../i18n';
import { useSession } from './session';

/** A refusal from the storefront API: its stable code, translated through errors.<code>. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(i18n.t(`errors.${code}`, { defaultValue: i18n.t('errors.generic') }));
  }
}

async function call<T>(method: string, path: string, body?: unknown, store?: string): Promise<T> {
  const session = useSession.getState();
  const headers: Record<string, string> = { 'x-storefront-tenant': store ?? session.store ?? '' };
  if (session.token) headers.authorization = `Bearer ${session.token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 401 && session.token) session.signOut();
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) throw new ApiError(res.status, (json as { code?: string } | undefined)?.code ?? 'generic');
  return json as T;
}

export const api = {
  get: <T>(path: string) => call<T>('GET', path),
  post: <T>(path: string, body?: unknown, store?: string) => call<T>('POST', path, body, store),
  put: <T>(path: string, body: unknown) => call<T>('PUT', path, body),
};

export const errorText = (err: unknown) => (err instanceof Error ? err.message : i18n.t('errors.generic'));
