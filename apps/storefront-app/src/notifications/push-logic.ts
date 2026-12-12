import { sfOrderNotificationDataSchema } from '@erp-platform/contracts';

/** The order a tapped notification is about; null for anything else (or a malformed payload). Pure. */
export function orderIdFromNotification(data: unknown): string | null {
  const parsed = sfOrderNotificationDataSchema.safeParse(data);
  return parsed.success ? parsed.data.orderId : null;
}

export type PushUnavailable = 'web' | 'expo_go_android' | 'no_project_id';

/**
 * Whether this build can get an Expo push token at all. Expo Go on Android lost remote push in SDK 53 (a development
 * or store build is needed), and a token needs the build's Expo project id. Pure.
 */
export function pushUnavailable(env: { os: string; expoGo: boolean; projectId: string | null | undefined }): PushUnavailable | null {
  if (env.os === 'web') return 'web';
  if (env.expoGo && env.os === 'android') return 'expo_go_android';
  if (!env.projectId) return 'no_project_id';
  return null;
}
