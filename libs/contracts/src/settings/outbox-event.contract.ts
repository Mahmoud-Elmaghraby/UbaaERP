import { z } from 'zod';

/** A background operation (outbox event): stock movement, journal entry… that runs after a document is confirmed. */
export const outboxEventSchema = z.object({
  id: z.string().uuid(),
  eventType: z.string(),
  status: z.enum(['pending', 'processing', 'processed', 'failed']),
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  entityType: z.string().nullable(),
  entityId: z.string().nullable(),
  /** The document's number (e.g. "DN-00012") when it can be resolved, to open it from the list. */
  documentNumber: z.string().nullable().optional(),
  createdAt: z.coerce.date(),
});
export type OutboxEventDto = z.infer<typeof outboxEventSchema>;

export const outboxSummarySchema = z.object({
  pending: z.number().int(),
  processing: z.number().int(),
  failed: z.number().int(),
});
export type OutboxSummaryDto = z.infer<typeof outboxSummarySchema>;

/**
 * W5: what one document still has to do in the background (stock movement, journal entry…) — shown as an alert on
 * the document so a confirmed delivery whose stock didn't move is visible where people look, not only in settings.
 */
export const documentBackgroundStatusSchema = z.object({
  /** Waiting or running (normally done within seconds). */
  waiting: z.number().int(),
  /** Gave up after every retry: the operation did not happen. */
  failed: z.number().int(),
  /** Why each failed one failed (the Arabic message of the error). */
  failures: z.array(z.object({ eventType: z.string(), reason: z.string().nullable() })),
});
export type DocumentBackgroundStatusDto = z.infer<typeof documentBackgroundStatusSchema>;
