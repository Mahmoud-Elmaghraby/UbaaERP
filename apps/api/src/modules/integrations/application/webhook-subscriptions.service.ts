import { Injectable } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type {
  IntegrationSaveWebhookInput,
  IntegrationWebhookCreatedDto,
  IntegrationWebhookDeliveryDto,
  IntegrationWebhookEventType,
  IntegrationWebhookSubscriptionDto,
} from '@erp-platform/contracts';
import type { TenantDatabase, WebhookSubscriptionsTable } from '../../../database/tenant/kysely-client';
import { SecretsEncryptionService } from '../../../shared/crypto/secrets-encryption.service';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { WebhookSenderService } from '../infrastructure/webhook-sender.service';

function toDto(row: Selectable<WebhookSubscriptionsTable>): IntegrationWebhookSubscriptionDto {
  return {
    id: row.id,
    url: row.url,
    eventTypes: row.event_types as IntegrationWebhookEventType[],
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Settings → Integrations (storefront plan §4.5–4.6): where order status changes are posted, and what was sent.
 * The signing secret is stored encrypted (shared/crypto) and only ever shown once, when it is set.
 */
@Injectable()
export class WebhookSubscriptionsService {
  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly secrets: SecretsEncryptionService,
    private readonly sender: WebhookSenderService,
  ) {}

  async list(schema: string): Promise<IntegrationWebhookSubscriptionDto[]> {
    const rows = await this.connections.getClient(schema).selectFrom('webhook_subscriptions').selectAll().orderBy('created_at').execute();
    return rows.map(toDto);
  }

  async create(schema: string, actorUserId: string, input: IntegrationSaveWebhookInput): Promise<IntegrationWebhookCreatedDto> {
    const secret = input.secret ?? randomBytes(32).toString('base64url');
    const row = await this.connections
      .getClient(schema)
      .insertInto('webhook_subscriptions')
      .values({
        id: randomUUID(),
        url: input.url,
        secret_encrypted: this.secrets.encrypt(secret),
        event_types: input.eventTypes,
        is_active: input.isActive,
        created_by: actorUserId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { ...toDto(row), secret };
  }

  /** A new secret replaces the old one at once (the receiver must be updated too). */
  async update(schema: string, id: string, input: IntegrationSaveWebhookInput): Promise<IntegrationWebhookCreatedDto> {
    const row = await this.connections
      .getClient(schema)
      .updateTable('webhook_subscriptions')
      .set({
        url: input.url,
        event_types: input.eventTypes,
        is_active: input.isActive,
        ...(input.secret ? { secret_encrypted: this.secrets.encrypt(input.secret) } : {}),
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw entityNotFound('WEBHOOK_SUBSCRIPTION', id);
    return { ...toDto(row), secret: input.secret ?? null };
  }

  async remove(schema: string, id: string): Promise<void> {
    const result = await this.connections.getClient(schema).deleteFrom('webhook_subscriptions').where('id', '=', id).executeTakeFirst();
    if (result.numDeletedRows === 0n) throw entityNotFound('WEBHOOK_SUBSCRIPTION', id);
  }

  /** The latest deliveries, newest first. */
  async deliveries(schema: string, limit = 50): Promise<IntegrationWebhookDeliveryDto[]> {
    const rows = await this.connections
      .getClient(schema)
      .selectFrom('webhook_deliveries')
      .selectAll()
      .orderBy('created_at', 'desc')
      .limit(Math.min(Math.max(limit, 1), 200))
      .execute();
    return rows.map((row) => toDeliveryDto(row));
  }

  /** Sends one delivery again now — also a failed one, which gets a fresh round of attempts. */
  async retry(schema: string, id: string): Promise<IntegrationWebhookDeliveryDto> {
    const db = this.connections.getClient(schema);
    const reset = await db
      .updateTable('webhook_deliveries')
      .set({ status: 'pending', attempts: sql<number>`CASE WHEN status = 'failed' THEN 0 ELSE attempts END`, next_attempt_at: sql<Date>`now()`, locked_until: null })
      .where('id', '=', id)
      .where('status', '!=', 'delivered')
      .executeTakeFirst();
    const exists = await db.selectFrom('webhook_deliveries').select('id').where('id', '=', id).executeTakeFirst();
    if (!exists) throw entityNotFound('WEBHOOK_DELIVERY', id);
    if (reset.numUpdatedRows > 0n) await this.sender.sendOne(db, id);
    return toDeliveryDto(await db.selectFrom('webhook_deliveries').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  }
}

function toDeliveryDto(row: Selectable<TenantDatabase['webhook_deliveries']>): IntegrationWebhookDeliveryDto {
  const payload = (row.payload ?? {}) as { salesOrder?: { number?: string } };
  return {
    id: row.id,
    subscriptionId: row.subscription_id,
    eventType: row.event_type,
    orderNumber: payload.salesOrder?.number ?? null,
    status: row.status as IntegrationWebhookDeliveryDto['status'],
    attempts: row.attempts,
    lastStatusCode: row.last_status_code,
    lastError: row.last_error,
    nextAttemptAt: row.next_attempt_at,
    deliveredAt: row.delivered_at,
    createdAt: row.created_at,
  };
}

