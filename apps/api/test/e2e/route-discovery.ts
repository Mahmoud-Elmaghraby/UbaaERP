// Reads every route of the running app with its guards and permission rules (shared by
// route-guards.e2e-spec.ts and isolation.e2e-spec.ts).
import type { INestApplication } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { ANY_PERMISSIONS_METADATA_KEY, PERMISSIONS_METADATA_KEY } from '../../src/shared/auth/require-permissions.decorator';
import { FEATURE_METADATA_KEY } from '../../src/shared/auth/require-feature.decorator';

export interface RouteInfo {
  controller: string;
  handler: string;
  verb: string;
  path: string;
  guards: string[];
  permissions: string[];
  anyPermissions: string[];
  features: string[];
}

export function collectRoutes(app: INestApplication): RouteInfo[] {
  const discovery = app.get(DiscoveryService);
  const scanner = app.get(MetadataScanner);
  const routes: RouteInfo[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as Record<string, unknown> | undefined;
    if (!instance || !wrapper.metatype) continue;
    const cls = wrapper.metatype as unknown as object;
    const prefix = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '');
    const prototype = Object.getPrototypeOf(instance) as object;
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = (prototype as Record<string, unknown>)[name] as object;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (path === undefined || method === undefined) continue;
      const names = (list: unknown[] | undefined) =>
        (list ?? []).map((guard) => (typeof guard === 'function' ? guard.name : (guard as object).constructor.name));
      const own = <T>(key: string): T | undefined => Reflect.getMetadata(key, handler) as T | undefined;
      const fromClass = <T>(key: string): T | undefined => Reflect.getMetadata(key, cls) as T | undefined;
      routes.push({
        controller: (cls as { name: string }).name,
        handler: name,
        verb: RequestMethod[method],
        path: `/${[prefix, ...(Array.isArray(path) ? path : [path])].filter(Boolean).join('/')}`.replace(/\/+/g, '/'),
        guards: [...names(fromClass<unknown[]>(GUARDS_METADATA)), ...names(own<unknown[]>(GUARDS_METADATA))],
        // PermissionsGuard: the handler's rule overrides the class's (getAllAndOverride).
        permissions: own<string[]>(PERMISSIONS_METADATA_KEY) ?? fromClass<string[]>(PERMISSIONS_METADATA_KEY) ?? [],
        anyPermissions: own<string[]>(ANY_PERMISSIONS_METADATA_KEY) ?? fromClass<string[]>(ANY_PERMISSIONS_METADATA_KEY) ?? [],
        // PlanFeatureGuard: class and handler keys both apply.
        features: [fromClass<string>(FEATURE_METADATA_KEY), own<string>(FEATURE_METADATA_KEY)].filter((k): k is string => Boolean(k)),
      });
    }
  }
  return routes;
}
