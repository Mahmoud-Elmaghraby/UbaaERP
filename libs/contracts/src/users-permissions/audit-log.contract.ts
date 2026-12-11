import { z } from 'zod';

export const auditLogSchema = z.object({
  id: z.guid(),
  userId: z.guid().nullable(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.coerce.date(),
});
export type AuditLogDto = z.infer<typeof auditLogSchema>;
