import { HttpException } from '@nestjs/common';

/**
 * Every refusal carries a stable `code` the app and panel translate (i18n keys, CLAUDE.md §9.1); the server sends
 * no user-facing text.
 */
export class AppError extends HttpException {
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super({ statusCode: status, code, ...extra }, status);
  }
}

/** Postgres unique-violation, optionally on one named constraint/index. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && (constraint === undefined || e.constraint === constraint);
}
