/**
 * Expo Push service shapes (https://docs.expo.dev/push-notifications/sending-notifications-custom/). Expo takes at
 * most 100 messages per send and 1000 ids per receipts call.
 */
export interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sound: 'default';
  priority: 'high';
  channelId: string;
  /** Seconds Expo / FCM / APNs keep trying to deliver. */
  ttl: number;
}

export type ExpoTicket = { status: 'ok'; id: string } | { status: 'error'; message: string; details?: { error?: string } };
export type ExpoReceipt = { status: 'ok' } | { status: 'error'; message: string; details?: { error?: string } };

export const EXPO_SEND_LIMIT = 100;
export const EXPO_RECEIPTS_LIMIT = 1000;
/** The Android notification channel the app creates for these. */
export const ORDER_STATUS_CHANNEL = 'order-status';

/** The token can never receive again: drop it. Other errors (rate limits, provider hiccups) are worth a retry. */
export const isDeadToken = (r: { status: string; details?: { error?: string } }): boolean => r.status === 'error' && r.details?.error === 'DeviceNotRegistered';

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
