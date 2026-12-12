import { createHmac } from 'node:crypto';
import { nextAttemptDelaySeconds, signWebhook, WEBHOOK_MAX_ATTEMPTS } from './webhook-sender.service';

describe('webhook signing and back-off', () => {
  it('signs "<t>.<body>" with HMAC-SHA256', () => {
    const body = '{"a":1}';
    const expected = createHmac('sha256', 'secret').update(`1700000000.${body}`).digest('hex');
    expect(signWebhook('secret', body, 1700000000)).toBe(`t=1700000000,v1=${expected}`);
    expect(signWebhook('other', body, 1700000000)).not.toBe(signWebhook('secret', body, 1700000000));
  });

  it('backs off 30 s, 2 min, 10 min, 30 min, 1 h, then 3 h', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 9].map(nextAttemptDelaySeconds)).toEqual([30, 120, 600, 1800, 3600, 10800, 10800, 10800]);
    expect(WEBHOOK_MAX_ATTEMPTS).toBe(10);
  });
});
