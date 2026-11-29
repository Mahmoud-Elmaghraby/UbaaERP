import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { UserTreasuryAccessDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { AUDIT_LOG_REPOSITORY, type AuditLogRepository } from '../ports/audit-log.repository';
import { ConflictError, isPostgresForeignKeyViolation } from '../errors';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';

/**
 * The treasuries a user may receive money into / pay money out of, and their own default box
 * (migration 0155, gaps #101 / #104 — owner's decision 2026-11-29). Enforced where money moves by
 * shared/treasury/treasury-access; read fresh from the database, so a change applies without a new
 * login. An empty list = every treasury of the user's branches.
 */
@Injectable()
export class UserTreasuryAccessService {
  constructor(@Inject(AUDIT_LOG_REPOSITORY) private readonly auditLogs: AuditLogRepository) {}

  async get(db: Kysely<TenantDatabase>, userId: string): Promise<UserTreasuryAccessDto> {
    const user = await db.selectFrom('users').select('default_treasury_id').where('id', '=', userId).executeTakeFirst();
    if (!user) throw entityNotFound('USER', userId);
    const rows = await db
      .selectFrom('user_treasury_access')
      .select(['treasury_id', 'can_deposit', 'can_withdraw'])
      .where('user_id', '=', userId)
      .execute();
    return {
      treasuries: rows.map((r) => ({ treasuryId: r.treasury_id, canDeposit: r.can_deposit, canWithdraw: r.can_withdraw })),
      defaultTreasuryId: user.default_treasury_id,
    };
  }

  async set(db: Kysely<TenantDatabase>, userId: string, input: UserTreasuryAccessDto, actingUserId: string): Promise<UserTreasuryAccessDto> {
    // A default box the user could not use would be preselected and then refused.
    if (input.defaultTreasuryId && input.treasuries.length > 0 && !input.treasuries.some((r) => r.treasuryId === input.defaultTreasuryId)) {
      throw new BusinessRuleError('The default treasury must be one of the treasuries the user may use.', {
        code: 'USER_TREASURY_ACCESS.DEFAULT_NOT_ALLOWED',
      });
    }
    try {
      await withTransaction(db, async (trx) => {
        const user = await trx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().executeTakeFirst();
        if (!user) throw entityNotFound('USER', userId);
        await trx.deleteFrom('user_treasury_access').where('user_id', '=', userId).execute();
        if (input.treasuries.length > 0) {
          await trx
            .insertInto('user_treasury_access')
            .values(input.treasuries.map((r) => ({ user_id: userId, treasury_id: r.treasuryId, can_deposit: r.canDeposit, can_withdraw: r.canWithdraw })))
            .execute();
        }
        await trx.updateTable('users').set({ default_treasury_id: input.defaultTreasuryId, updated_at: new Date() }).where('id', '=', userId).execute();
      });
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new ConflictError('One or more treasury IDs do not exist.', { code: 'USER_TREASURY_ACCESS.INVALID_TREASURY_IDS' });
      }
      throw err;
    }
    await this.auditLogs.record(db, {
      userId: actingUserId,
      action: 'user.treasury_access_set',
      entityType: 'user',
      entityId: userId,
      metadata: { treasuries: input.treasuries, defaultTreasuryId: input.defaultTreasuryId },
    });
    return this.get(db, userId);
  }
}
