import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { StoredSession, TokenStore } from '../api/token-store';

/**
 * Keychain / Keystore on the phone. expo-secure-store has no web implementation; the web build exists only to
 * preview the app in a browser during development, so it falls back to localStorage there.
 */
const storage =
  Platform.OS === 'web'
    ? {
        getItemAsync: async (k: string) => globalThis.localStorage?.getItem(k) ?? null,
        setItemAsync: async (k: string, v: string) => globalThis.localStorage?.setItem(k, v),
        deleteItemAsync: async (k: string) => globalThis.localStorage?.removeItem(k),
      }
    : SecureStore;

const KEY = 'sf.session';
const DEVICE_KEY = 'sf.device_id';

/** The session in the Keychain / Keystore; a memory copy avoids a native read on every request. */
export class SecureTokenStore implements TokenStore {
  private cache: StoredSession | null | undefined;

  async load(): Promise<StoredSession | null> {
    if (this.cache !== undefined) return this.cache;
    const raw = await storage.getItemAsync(KEY);
    this.cache = raw ? (JSON.parse(raw) as StoredSession) : null;
    return this.cache;
  }

  async save(session: StoredSession): Promise<void> {
    this.cache = session;
    await storage.setItemAsync(KEY, JSON.stringify(session));
  }

  async clear(): Promise<void> {
    this.cache = null;
    await storage.deleteItemAsync(KEY);
  }
}

let deviceId: string | null = null;

/** A stable id per install; the server binds refresh tokens to it. Not a secret. */
export async function getDeviceId(): Promise<string> {
  if (deviceId) return deviceId;
  deviceId = await storage.getItemAsync(DEVICE_KEY);
  if (!deviceId) {
    deviceId = randomId();
    await storage.setItemAsync(DEVICE_KEY, deviceId);
  }
  return deviceId;
}

/** 32 hex chars. Used for the device id and idempotency keys, which need uniqueness, not secrecy. */
export function randomId(): string {
  let out = '';
  for (let i = 0; i < 32; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}
