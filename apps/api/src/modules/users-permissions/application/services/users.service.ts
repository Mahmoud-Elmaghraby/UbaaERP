import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import { ROLE_REPOSITORY, type RoleRepository } from '../ports/role.repository';
import { AUDIT_LOG_REPOSITORY, type AuditLogRepository } from '../ports/audit-log.repository';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '../ports/refresh-token.repository';
import type { CreateUserInput, UpdateUserInput, User } from '../../domain/user.entity';
import { ConflictError, isPostgresUniqueViolation } from '../errors';
import { duplicateEntity, entityNotFound } from '../../../../shared/errors/entity-errors';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import { OWNER_ROLE_ID } from '../../../../database/tenant/well-known-ids';
import { hashSecret, verifySecret } from '../../../../shared/auth/password-hash';
import { assertMayGrant } from './grant-limit';

const MIN_PASSWORD_LENGTH = 8;

@Injectable()
export class UsersService {
  constructor(
    @Inject(USER_REPOSITORY) private readonly repository: UserRepository,
    @Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
    @Inject(AUDIT_LOG_REPOSITORY) private readonly auditLogs: AuditLogRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
  ) {}

  /**
   * Owner-account protection, used by every admin action on another user:
   * - only an Owner may act on an Owner account or hand out the Owner role
   *   (otherwise anyone with users.manage could make themselves Owner, or
   *   reset an Owner's password and sign in as them);
   * - the tenant must keep at least one active Owner (demoting or
   *   deactivating the last one would lock everybody out of users/roles).
   */
  async assertMayManage(
    db: Kysely<TenantDatabase>,
    target: User,
    actingUserId: string,
    change: { newRoleId?: string; deactivate?: boolean } = {},
  ): Promise<void> {
    const targetIsOwner = target.roleId === OWNER_ROLE_ID;
    const grantsOwner = change.newRoleId === OWNER_ROLE_ID && !targetIsOwner;
    if (targetIsOwner || grantsOwner) {
      const actor = target.id === actingUserId ? target : await this.repository.findById(db, actingUserId);
      if (actor?.roleId !== OWNER_ROLE_ID) {
        throw new BusinessRuleError('Only an Owner can manage Owner accounts or grant the Owner role.', {
          code: 'USER.OWNER_ONLY',
        });
      }
    }
    const losesOwner =
      targetIsOwner &&
      target.isActive &&
      ((change.newRoleId !== undefined && change.newRoleId !== OWNER_ROLE_ID) || change.deactivate === true);
    if (losesOwner && (await this.repository.countActiveWithRole(db, OWNER_ROLE_ID, target.id)) === 0) {
      throw new BusinessRuleError('The tenant must keep at least one active Owner.', { code: 'USER.LAST_OWNER' });
    }
  }

  list(db: Kysely<TenantDatabase>): Promise<User[]> {
    return this.repository.list(db);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<User> {
    const user = await this.repository.findById(db, id);
    if (!user) throw entityNotFound('USER', id);
    return user;
  }

  async create(db: Kysely<TenantDatabase>, input: CreateUserInput, actingUserId: string): Promise<User> {
    if (input.password.length < MIN_PASSWORD_LENGTH) {
      throw new ConflictError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, {
        code: 'USER.PASSWORD_TOO_SHORT',
        params: { minLength: MIN_PASSWORD_LENGTH },
      });
    }
    // roleId is validated here (not left to the DB's FK constraint)
    // because RoleRepository lives in this same module — no cross-module
    // boundary crossed, unlike branch_id validation (see
    // UserBranchAccessService's comment on that trade-off).
    const role = await this.roles.findById(db, input.roleId);
    if (!role) throw entityNotFound('ROLE', input.roleId);
    if (input.roleId === OWNER_ROLE_ID) {
      const actor = await this.repository.findById(db, actingUserId);
      if (actor?.roleId !== OWNER_ROLE_ID) {
        throw new BusinessRuleError('Only an Owner can grant the Owner role.', { code: 'USER.OWNER_ONLY' });
      }
    }
    await assertMayGrant(db, { roles: this.roles, users: this.repository }, actingUserId, role.permissionKeys);

    const email = input.email.trim().toLowerCase();
    const passwordHash = await hashSecret(input.password);

    try {
      const user = await this.repository.create(db, {
        email,
        passwordHash,
        fullName: input.fullName,
        roleId: input.roleId,
        isActive: input.isActive ?? true,
      });
      await this.auditLogs.record(db, {
        userId: actingUserId,
        action: 'user.created',
        entityType: 'user',
        entityId: user.id,
        metadata: { email: user.email, roleId: user.roleId },
      });
      return user;
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw duplicateEntity('USER', 'email', email);
      }
      throw err;
    }
  }

  /** The audit's field format for a user edit (gap #58). */
  private async userChanges(db: Kysely<TenantDatabase>, before: User, after: User): Promise<{ field: string; from?: unknown; to?: unknown; fromLabel?: string | null; toLabel?: string | null }[]> {
    const fields: { field: string; from?: unknown; to?: unknown; fromLabel?: string | null; toLabel?: string | null }[] = [];
    if (before.fullName !== after.fullName) fields.push({ field: 'full_name', from: before.fullName, to: after.fullName });
    if (before.email !== after.email) fields.push({ field: 'email', from: before.email, to: after.email });
    if (before.isActive !== after.isActive) fields.push({ field: 'is_active', from: before.isActive, to: after.isActive });
    if (before.roleId !== after.roleId) {
      const [was, now] = await Promise.all([this.roles.findById(db, before.roleId), this.roles.findById(db, after.roleId)]);
      fields.push({ field: 'role_id', from: before.roleId, to: after.roleId, fromLabel: was?.name ?? null, toLabel: now?.name ?? null });
    }
    return fields;
  }

  async update(
    db: Kysely<TenantDatabase>,
    id: string,
    input: UpdateUserInput,
    actingUserId: string,
  ): Promise<User> {
    const newRole = input.roleId !== undefined ? await this.roles.findById(db, input.roleId) : null;
    if (input.roleId !== undefined && !newRole) throw entityNotFound('ROLE', input.roleId);
    if (input.isActive === false && id === actingUserId) {
      throw new ConflictError('You cannot deactivate your own account.', {
        code: 'USER.CANNOT_DEACTIVATE_SELF',
      });
    }
    const existing = await this.repository.findById(db, id);
    if (!existing) throw entityNotFound('USER', id);
    await this.assertMayManage(db, existing, actingUserId, {
      newRoleId: input.roleId,
      deactivate: input.isActive === false && existing.isActive,
    });
    if (newRole && newRole.id !== existing.roleId) {
      // Your own role is changed by someone else (an Owner may still step down; the last-Owner rule above holds).
      if (id === actingUserId && existing.roleId !== OWNER_ROLE_ID) {
        throw new BusinessRuleError('You cannot change your own role.', { code: 'USER.CANNOT_CHANGE_OWN_ROLE' });
      }
      await assertMayGrant(db, { roles: this.roles, users: this.repository }, actingUserId, newRole.permissionKeys);
    }

    const user = await this.repository.update(db, id, input);
    if (!user) throw entityNotFound('USER', id);

    await this.auditLogs.record(db, {
      userId: actingUserId,
      action: 'user.updated',
      entityType: 'user',
      entityId: user.id,
      // Gap #58: each changed field from → to; a role change carries both roles' names.
      metadata: { fields: await this.userChanges(db, existing, user) },
    });

    // Deactivation alone does NOT invalidate a still-valid access token
    // already in someone's hands (permissions/active-status are only
    // re-checked on refresh — see PermissionsGuard's and AuthService's
    // own comments on that bounded staleness window). Revoking every
    // refresh token here closes the other half of the gap: the user
    // cannot silently stay logged in past their current access token's
    // TTL by refreshing, and this is also the real incident-response
    // action ("kick this user out now") an Owner needs when deactivating
    // someone, not just a side-effect worth mentioning.
    if (input.isActive === false) {
      await this.refreshTokens.revokeAllForUser(db, id);
      await this.auditLogs.record(db, {
        userId: actingUserId,
        action: 'user.sessions_revoked',
        entityType: 'user',
        entityId: user.id,
        metadata: { reason: 'deactivated' },
      });
    }
    return user;
  }

  /**
   * Force-logout: revokes every refresh token currently issued to a
   * user, without changing anything else about their account. Two
   * callers use this: an admin acting on another user (suspected
   * compromise, offboarding in progress but not yet a full
   * deactivation) via UsersController, and a user revoking their own
   * other sessions ("log out everywhere") via the /me variant.
   */
  async revokeSessions(db: Kysely<TenantDatabase>, targetUserId: string, actingUserId: string): Promise<void> {
    const user = await this.repository.findById(db, targetUserId);
    if (!user) throw entityNotFound('USER', targetUserId);
    if (targetUserId !== actingUserId) await this.assertMayManage(db, user, actingUserId);

    await this.refreshTokens.revokeAllForUser(db, targetUserId);
    await this.auditLogs.record(db, {
      userId: actingUserId,
      action: 'user.sessions_revoked',
      entityType: 'user',
      entityId: targetUserId,
      metadata: { reason: actingUserId === targetUserId ? 'self_requested' : 'admin_requested' },
    });
  }

  /**
   * An administrator sets someone else's password — the only recovery path
   * on the desktop build, which has no e-mail. Signs the user out of every
   * device; the new password is told to them in person.
   */
  async setPassword(
    db: Kysely<TenantDatabase>,
    targetUserId: string,
    newPassword: string,
    actingUserId: string,
  ): Promise<void> {
    if (targetUserId === actingUserId) {
      throw new BusinessRuleError('Use change-password for your own account.', { code: 'USER.USE_CHANGE_PASSWORD' });
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      throw new ConflictError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, {
        code: 'USER.PASSWORD_TOO_SHORT',
        params: { minLength: MIN_PASSWORD_LENGTH },
      });
    }
    const user = await this.repository.findById(db, targetUserId);
    if (!user) throw entityNotFound('USER', targetUserId);
    await this.assertMayManage(db, user, actingUserId);

    const passwordHash = await hashSecret(newPassword);
    await this.repository.updatePasswordHash(db, targetUserId, passwordHash);
    await this.refreshTokens.revokeAllForUser(db, targetUserId);
    await this.auditLogs.record(db, {
      userId: actingUserId,
      action: 'user.password_set',
      entityType: 'user',
      entityId: targetUserId,
      metadata: {},
    });
  }

  /** Lifts a wrong-password lockout now (the lock is read from the audit log, so this entry resets it). */
  async unlock(db: Kysely<TenantDatabase>, targetUserId: string, actingUserId: string): Promise<void> {
    const user = await this.repository.findById(db, targetUserId);
    if (!user) throw entityNotFound('USER', targetUserId);
    await this.assertMayManage(db, user, actingUserId);
    await this.auditLogs.record(db, {
      userId: actingUserId,
      action: 'user.unlocked',
      entityType: 'user',
      entityId: targetUserId,
      metadata: {},
    });
  }

  async changeOwnPassword(
    db: Kysely<TenantDatabase>,
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      throw new ConflictError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, {
        code: 'USER.PASSWORD_TOO_SHORT',
        params: { minLength: MIN_PASSWORD_LENGTH },
      });
    }
    const user = await this.repository.findById(db, userId);
    if (!user) throw entityNotFound('USER', userId);

    const authRecord = await this.repository.findByEmailForAuth(db, user.email);
    if (!authRecord) throw entityNotFound('USER', userId);

    const { matches } = await verifySecret(currentPassword, authRecord.passwordHash);
    if (!matches) {
      throw new ConflictError('Current password is incorrect.', {
        code: 'USER.CURRENT_PASSWORD_INCORRECT',
      });
    }

    const passwordHash = await hashSecret(newPassword);
    await this.repository.updatePasswordHash(db, userId, passwordHash);
    // A stolen session must not outlive the password it was opened with (security review 2026-12-09).
    await this.refreshTokens.revokeAllForUser(db, userId);
    await this.auditLogs.record(db, {
      userId,
      action: 'user.password_changed',
      entityType: 'user',
      entityId: userId,
      metadata: {},
    });
  }
}
