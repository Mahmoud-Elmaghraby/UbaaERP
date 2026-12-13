import { useQueryClient } from '@tanstack/react-query';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { api } from '../api/api';
import i18n from '../i18n/i18n';
import { orderIdFromNotification, pushUnavailable } from './push-logic';

/** Must match ORDER_STATUS_CHANNEL on the server (notifications/domain/expo-push.ts). */
const CHANNEL = 'order-status';

// Shown even while the app is open: the customer is often on the orders screen waiting for it.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

function unavailable() {
  const projectId = (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ?? Constants.easConfig?.projectId;
  return {
    reason: pushUnavailable({ os: Platform.OS, expoGo: Constants.executionEnvironment === ExecutionEnvironment.StoreClient, projectId }),
    projectId,
  };
}

/**
 * Registers this phone for order-status notifications (tier A3). `ask` = show the system prompt if never answered:
 * done right after the customer's first order, when the reason is obvious; at launch it only re-sends the token of a
 * phone that already allowed it. Never throws: notifications are a convenience, not a reason to fail a screen.
 */
export async function registerForPush(ask: boolean): Promise<void> {
  try {
    const { reason, projectId } = unavailable();
    if (reason) return;
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL, { name: i18n.t('push.channel'), importance: Notifications.AndroidImportance.HIGH });
    }
    const current = await Notifications.getPermissionsAsync();
    const status = current.status !== 'granted' && ask && current.canAskAgain ? (await Notifications.requestPermissionsAsync()).status : current.status;
    if (status !== 'granted') return;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: projectId! });
    await api.put('/app/v1/me/push-token', { body: { token } });
  } catch (err) {
    console.warn('[push] registration failed', err);
  }
}

/** Signed in: re-sends the token, opens the order a tapped notification is about, refreshes orders when one arrives. */
// Not available on web (it throws there); Platform.OS never changes at runtime, so the hook order stays fixed.
const useLastNotificationResponse: typeof Notifications.useLastNotificationResponse = Platform.OS === 'web' ? () => null : Notifications.useLastNotificationResponse;

export function usePushNotifications(signedIn: boolean): void {
  const queryClient = useQueryClient();
  const response = useLastNotificationResponse();

  useEffect(() => {
    if (signedIn) void registerForPush(false);
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn || !response) return;
    const orderId = orderIdFromNotification(response.notification.request.content.data);
    if (orderId) {
      router.push(`/order/${orderId}`);
      void Notifications.clearLastNotificationResponseAsync();
    }
  }, [signedIn, response]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = Notifications.addNotificationReceivedListener((n) => {
      if (orderIdFromNotification(n.request.content.data)) void queryClient.invalidateQueries({ queryKey: ['orders'] });
    });
    return () => sub.remove();
  }, [queryClient]);
}
