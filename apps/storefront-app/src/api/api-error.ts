/**
 * A refused or failed request. `code` is the server's stable error code (apps/storefront-api AppError), which the
 * UI translates through `errors.<code>`; `network` and `bad_response` are the app's own.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: unknown = null,
  ) {
    super(code);
    this.name = 'ApiError';
  }

  static network(cause: unknown): ApiError {
    const e = new ApiError(0, 'network');
    (e as { cause?: unknown }).cause = cause;
    return e;
  }
}
