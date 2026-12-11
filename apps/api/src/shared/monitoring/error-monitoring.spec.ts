import type { ErrorEvent } from '@sentry/node';
import { initErrorMonitoring, reportError, scrubEvent } from './error-monitoring';

describe('error monitoring', () => {
  it('removes bodies, cookies, query strings, auth headers and everything but the user id', () => {
    const event = scrubEvent({
      type: undefined,
      request: {
        url: '/sales-invoices',
        method: 'POST',
        data: { customerName: 'x' },
        cookies: { refresh_token: 'secret' },
        query_string: 'q=name',
        headers: { Authorization: 'Bearer t', cookie: 'a=b', 'x-tenant-schema': 'alomda', 'user-agent': 'ua' },
      },
      user: { id: 'u1', email: 'someone@example.com', ip_address: '1.2.3.4' },
    } as ErrorEvent);

    expect(event.request).toEqual({ url: '/sales-invoices', method: 'POST', headers: { 'user-agent': 'ua' } });
    expect(event.user).toEqual({ id: 'u1' });
  });

  it('stays off without SENTRY_DSN, and reporting is then a no-op', () => {
    const before = process.env.SENTRY_DSN;
    delete process.env.SENTRY_DSN;
    try {
      expect(initErrorMonitoring('api')).toBe(false);
      expect(() => reportError(new Error('ignored'))).not.toThrow();
    } finally {
      if (before !== undefined) process.env.SENTRY_DSN = before;
    }
  });
});
