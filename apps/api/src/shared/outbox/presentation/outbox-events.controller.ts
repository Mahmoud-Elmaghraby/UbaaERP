import { Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import {
  documentBackgroundStatusSchema,
  outboxEventSchema,
  outboxSummarySchema,
  type DocumentBackgroundStatusDto,
  type OutboxEventDto,
  type OutboxSummaryDto,
} from '@erp-platform/contracts';
import { Inject } from '@nestjs/common';
import { TenantConnectionManager } from '../../tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { PermissionsGuard } from '../../auth/permissions.guard';
import { RequirePermissions } from '../../auth/require-permissions.decorator';
import { OUTBOX_EVENT_REPOSITORY, type OutboxEventRepository } from '../application/ports/outbox-event.repository';
import type { OutboxEvent, OutboxEventStatus } from '../domain/outbox-event.entity';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';
import { documentReferenceKey, resolveDocumentReferences } from '../../documents/document-reference-reader';

const VISIBLE: OutboxEventStatus[] = ['pending', 'processing', 'failed'];

function entityOf(event: OutboxEvent): { entityType: string | null; entityId: string | null } {
  const payload = event.payload as { entityType?: unknown; entityId?: unknown };
  return {
    entityType: typeof payload.entityType === 'string' ? payload.entityType : null,
    entityId: typeof payload.entityId === 'string' ? payload.entityId : null,
  };
}

function toDto(event: OutboxEvent, documentNumber: string | null): OutboxEventDto {
  return outboxEventSchema.parse({
    id: event.id,
    eventType: event.eventType,
    status: event.status,
    attempts: event.attempts,
    lastError: event.lastError,
    ...entityOf(event),
    documentNumber,
    createdAt: event.createdAt,
  });
}

/**
 * "Background operations" (العمليات في الخلفية): the outbox rows that
 * haven't completed — waiting, in progress, or failed after every retry —
 * so an admin can see why a stock movement / journal entry didn't happen
 * and send it again once the cause is fixed (e.g. stock was received).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('settings.manage')
@AuditChanges('system', 'outbox_event', { table: 'outbox_events' })
@Controller('outbox-events')
export class OutboxEventsController {
  constructor(
    @Inject(OUTBOX_EVENT_REPOSITORY) private readonly repository: OutboxEventRepository,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get('summary')
  async summary(@CurrentTenantSchema() schema: string): Promise<OutboxSummaryDto> {
    const counts = await this.repository.countByStatus(this.connections.getClient(schema));
    return outboxSummarySchema.parse({
      pending: counts.pending ?? 0,
      processing: counts.processing ?? 0,
      failed: counts.failed ?? 0,
    });
  }

  @Get()
  async list(@CurrentTenantSchema() schema: string, @Query('status') status?: string): Promise<OutboxEventDto[]> {
    const statuses = status && (VISIBLE as string[]).includes(status) ? [status as OutboxEventStatus] : VISIBLE;
    const db = this.connections.getClient(schema);
    const events = await this.repository.list(db, { statuses, limit: 200 });
    // W5: the document's number, so the admin can open it from the list.
    const references = await resolveDocumentReferences(
      db,
      events.map((event) => {
        const { entityType, entityId } = entityOf(event);
        return { referenceType: entityType, referenceId: entityId };
      }),
    );
    return events.map((event) => {
      const { entityType, entityId } = entityOf(event);
      const number = entityType && entityId ? references.get(documentReferenceKey(entityType, entityId))?.number : null;
      return toDto(event, number ?? null);
    });
  }

  /** Puts a failed operation back in the queue (fresh retry budget). */
  @Post(':id/retry')
  @HttpCode(204)
  async retry(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    const requeued = await this.repository.requeueFailed(this.connections.getClient(schema), id);
    if (!requeued) throw new NotFoundException('No failed operation with this id.');
  }
}

/**
 * W5: one document's background operations, for the alert on its page. Any signed-in user who can open the document
 * sees whether its stock movement / journal entry is still waiting or failed (and why); only the counts and the
 * reason are returned, and only for the document asked about. Retrying stays on the admin screen above.
 */
@UseGuards(JwtAuthGuard)
@Controller('background-status')
export class DocumentBackgroundStatusController {
  constructor(
    @Inject(OUTBOX_EVENT_REPOSITORY) private readonly repository: OutboxEventRepository,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get(':entityId')
  async forDocument(
    @CurrentTenantSchema() schema: string,
    @Param('entityId', new ParseUUIDPipe()) entityId: string,
  ): Promise<DocumentBackgroundStatusDto> {
    const events = await this.repository.listOpenForEntity(this.connections.getClient(schema), entityId);
    const failed = events.filter((event) => event.status === 'failed');
    return documentBackgroundStatusSchema.parse({
      waiting: events.length - failed.length,
      failed: failed.length,
      failures: failed.map((event) => ({ eventType: event.eventType, reason: event.lastError })),
    });
  }
}
