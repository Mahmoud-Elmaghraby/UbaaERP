import Constants from 'expo-constants';

export interface AppConfig {
  /** The client's app name (white-label). */
  name: string;
  apiUrl: string;
  tenant: string;
  colors: { primary: string; primaryDark: string };
}

/** What app.config.ts puts in `extra`. */
interface ConfigExtra {
  storefrontTenant?: string;
  apiUrl?: string | null;
  colors?: AppConfig['colors'];
}

const STOREFRONT_DEV_PORT = 3100;

/**
 * Reads the client config app.config.ts baked in. In development with no EXPO_PUBLIC_API_URL, the API is the
 * storefront-api on the same machine as the Metro server, so a phone on the same Wi-Fi reaches it.
 */
export function readAppConfig(): AppConfig {
  const extra = (Constants.expoConfig?.extra ?? {}) as ConfigExtra;
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  const apiUrl = extra.apiUrl ?? (host ? `http://${host}:${STOREFRONT_DEV_PORT}` : null);
  if (!apiUrl) throw new Error('No API URL: set EXPO_PUBLIC_API_URL');
  if (!extra.storefrontTenant) throw new Error('No storefront tenant in the client config');
  return {
    name: Constants.expoConfig?.name ?? '',
    apiUrl: apiUrl.replace(/\/$/, ''),
    tenant: extra.storefrontTenant,
    colors: extra.colors ?? { primary: '#0F77C8', primaryDark: '#0B2D4D' },
  };
}
