import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { AUDIT_LOG_REPOSITORY, type AuditLogRepository } from '../ports/audit-log.repository';
import type { AuditLog, AuditLogFilters } from '../../domain/audit-log.entity';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

@Injectable()
export class AuditLogsService {
  constructor(@Inject(AUDIT_LOG_REPOSITORY) private readonly repository: AuditLogRepository) {}

  list(
    db: Kysely<TenantDatabase>,
    filters: AuditLogFilters,
    limit = DEFAULT_LIMIT,
    offset = 0,
  ): Promise<AuditLog[]> {
    const boundedLimit = Math.min(Math.max(limit, 1), MAX_LIMIT);
    return this.repository.list(db, filters, boundedLimit, Math.max(offset, 0));
  }

  /** One page with the number of matching entries (the audit log page's page count, gap #59). */
  async page(
    db: Kysely<TenantDatabase>,
    filters: AuditLogFilters,
    limit = DEFAULT_LIMIT,
    offset = 0,
  ): Promise<{ items: AuditLog[]; total: number; limit: number; offset: number }> {
    const boundedLimit = Math.min(Math.max(limit, 1), MAX_LIMIT);
    const boundedOffset = Math.max(offset, 0);
    const [items, total] = await Promise.all([
      this.repository.list(db, filters, boundedLimit, boundedOffset),
      this.repository.count(db, filters),
    ]);
    return { items, total, limit: boundedLimit, offset: boundedOffset };
  }
}
