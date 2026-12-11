import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { createStorefrontTenantClient, type StorefrontTenantDatabase } from '../../database/tenant/kysely-client';

/**
 * One cached Kysely client (and pg pool) per storefront schema, never one per request — the ERP's
 * TenantConnectionManager pattern. `activeSchemaCount` is the pool-count metric CLAUDE.md §2.3 asks to watch.
 */
@Injectable()
export class StorefrontConnectionManager implements OnApplicationShutdown {
  private readonly clients = new Map<string, Kysely<StorefrontTenantDatabase>>();

  constructor(private readonly databaseUrl: string) {}

  getClient(schemaName: string): Kysely<StorefrontTenantDatabase> {
    let client = this.clients.get(schemaName);
    if (!client) {
      client = createStorefrontTenantClient(this.databaseUrl, schemaName);
      this.clients.set(schemaName, client);
    }
    return client;
  }

  get activeSchemaCount(): number {
    return this.clients.size;
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.clients.values()].map((client) => client.destroy()));
    this.clients.clear();
  }
}
