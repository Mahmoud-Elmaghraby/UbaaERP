/** `path?a=1&b=x`, leaving out empty values; values are URL-encoded. */
export function withQuery(path: string, params: Record<string, string | number | undefined | null>): string {
  const parts = Object.entries(params)
    .filter((e): e is [string, string | number] => e[1] !== undefined && e[1] !== null && e[1] !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `${path}?${parts.join('&')}` : path;
}
