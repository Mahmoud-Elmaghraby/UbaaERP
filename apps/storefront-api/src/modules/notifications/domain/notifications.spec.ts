import { SF_EXPO_PUSH_TOKEN_PATTERN as EXPO_TOKEN_PATTERN } from '@erp-platform/contracts';
import { chunk, isDeadToken } from './expo-push';
import { notifies, notifyBackoffMs, orderStatusMessage } from './order-status-message';

describe('order status message', () => {
  it('has a title with the order number and a text per status', () => {
    expect(orderStatusMessage('SF-000012', 'accepted')).toEqual({ title: 'طلب SF-000012', body: 'المحل أكّد طلبك وبيجهّزه.' });
    expect(notifies('submitted')).toBe(false);
    expect(notifies('delivered')).toBe(true);
  });

  it('backs off from 15 s to at most 15 min', () => {
    expect([1, 2, 3, 20].map(notifyBackoffMs)).toEqual([15_000, 30_000, 60_000, 900_000]);
  });
});

describe('expo push', () => {
  it('accepts only Expo push tokens', () => {
    expect(EXPO_TOKEN_PATTERN.test('ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]')).toBe(true);
    expect(EXPO_TOKEN_PATTERN.test('ExpoPushToken[abcdefghij_-1]')).toBe(true);
    expect(EXPO_TOKEN_PATTERN.test('fcm-raw-token')).toBe(false);
    expect(EXPO_TOKEN_PATTERN.test('ExponentPushToken[short]')).toBe(false);
  });

  it('drops a token only when the device is gone', () => {
    expect(isDeadToken({ status: 'error', details: { error: 'DeviceNotRegistered' } })).toBe(true);
    expect(isDeadToken({ status: 'error', details: { error: 'MessageRateExceeded' } })).toBe(false);
    expect(isDeadToken({ status: 'ok' })).toBe(false);
  });

  it('chunks', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2)).toEqual([]);
  });
});
