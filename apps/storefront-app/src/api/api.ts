import { readAppConfig } from '../config/app-config';
import { getDeviceId, SecureTokenStore } from '../auth/secure-token-store';
import { HttpClient } from './http-client';

const config = readAppConfig();

type Listener = () => void;
const expiredListeners = new Set<Listener>();

/** Lets the auth layer send the user to sign-in when the server refuses the refresh token. */
export function onSessionExpired(listener: Listener): () => void {
  expiredListeners.add(listener);
  return () => expiredListeners.delete(listener);
}

export const tokenStore = new SecureTokenStore();

export const api = new HttpClient({
  baseUrl: config.apiUrl,
  tenant: config.tenant,
  tokens: tokenStore,
  deviceId: getDeviceId,
  onSessionExpired: () => expiredListeners.forEach((l) => l()),
});
