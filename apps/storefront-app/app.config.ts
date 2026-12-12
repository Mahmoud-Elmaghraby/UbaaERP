/**
 * One codebase, one binary per client (white-label). STOREFRONT_CLIENT picks clients/<client>.json at build
 * time; the client's slug is sent as `x-storefront-tenant` on every request (apps/storefront-api tenancy).
 * EXPO_PUBLIC_STOREFRONT_TENANT / EXPO_PUBLIC_API_URL override the slug and the API for local development.
 */
import type { ConfigContext, ExpoConfig } from 'expo/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface ClientConfig {
  name: string;
  storefrontTenant: string;
  scheme: string;
  androidPackage: string;
  iosBundleId: string;
  colors: { primary: string; primaryDark: string };
  /** The client's Expo (EAS) project id: needed for push tokens (tier A3). Unset = no notifications in this build. */
  easProjectId?: string;
  /** FCM config from the client's Firebase project, kept next to its json (Android push). */
  googleServicesFile?: string;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const clientKey = process.env.STOREFRONT_CLIENT ?? 'alomda';
  if (!/^[a-z0-9-]+$/.test(clientKey)) throw new Error(`Bad STOREFRONT_CLIENT: ${clientKey}`);
  const client = JSON.parse(readFileSync(join(__dirname, 'clients', `${clientKey}.json`), 'utf8')) as ClientConfig;

  return {
    ...config,
    name: client.name,
    slug: `ubaa-storefront-${clientKey}`,
    scheme: client.scheme,
    version: '0.1.0',
    orientation: 'portrait',
    userInterfaceStyle: 'light',
    android: {
      package: client.androidPackage,
      ...(client.googleServicesFile ? { googleServicesFile: join('clients', client.googleServicesFile) } : {}),
    },
    ios: { bundleIdentifier: client.iosBundleId, supportsTablet: false },
    plugins: ['expo-router', 'expo-secure-store', 'expo-sharing', ['expo-notifications', { color: client.colors.primary }], ['expo-localization', { supportsRTL: true, forcesRTL: true }]],
    extra: {
      ...config.extra,
      supportsRTL: true,
      forcesRTL: true,
      storefrontTenant: process.env.EXPO_PUBLIC_STOREFRONT_TENANT ?? client.storefrontTenant,
      apiUrl: process.env.EXPO_PUBLIC_API_URL ?? null,
      colors: client.colors,
      ...(client.easProjectId ? { eas: { projectId: client.easProjectId } } : {}),
    },
  };
};
