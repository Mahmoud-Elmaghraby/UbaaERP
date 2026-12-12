import { Alert, Platform } from 'react-native';

/** A yes/no question; Alert has no buttons on web, so the preview uses the browser's confirm. */
export function confirm(message: string, ok: string, cancel: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(globalThis.confirm?.(message) ?? true);
  return new Promise((resolve) =>
    Alert.alert('', message, [
      { text: cancel, style: 'cancel', onPress: () => resolve(false) },
      { text: ok, onPress: () => resolve(true) },
    ]),
  );
}

export function notify(message: string): void {
  if (Platform.OS === 'web') globalThis.alert?.(message);
  else Alert.alert('', message);
}
