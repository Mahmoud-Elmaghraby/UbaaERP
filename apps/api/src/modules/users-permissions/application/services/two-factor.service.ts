import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { verifySecret } from '../../../../shared/auth/password-hash';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { USER_REPOSITORY, type UserRepository } from '../ports/user.repository';
import { BACKUP_CODE_REPOSITORY, type BackupCodeRepository } from '../ports/backup-code.repository';
import { AUDIT_LOG_REPOSITORY, type AuditLogRepository } from '../ports/audit-log.repository';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '../ports/refresh-token.repository';
import { SecretsEncryptionService } from '../../../../shared/crypto/secrets-encryption.service';
import { TotpService } from './totp.service';
import { AuthenticationError, ConflictError } from '../errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';

const BACKUP_CODE_COUNT = 8;

function hashBackupCode(code: string): string {
  // Backup codes are single-use and high-entropy (32 random bits each,
  // 8 hex characters) and are only ever compared for exact equality —
  // a fast SHA-256 lookup hash is appropriate here, the same reasoning
  // already used for refresh_tokens/account_action_tokens (unlike
  // passwords, there is no low-entropy-guessing risk a slow hash like
  // scrypt would mitigate).
  return createHash('sha256').update(code).digest('hex');
}

function normalizeBackupCode(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-F0-9]/g, '');
}

function generateBackupCode(): string {
  const raw = randomBytes(4).toString('hex').toUpperCase(); // 8 hex chars, 32 bits.
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/**
 * Optional, per-user TOTP two-factor authentication (claude/settings-
 * module-audit.md §2.5, Task 8) — modeled on Odoo's approach: opt-in
 * per user, not an org-wide mandatory setting. A mandatory rollout would
 * need its own enforcement/exception design (e.g. what happens to a
 * locked-out Owner) — a real product decision deliberately left open,
 * not invented here.
 *
 * Setup is two steps on purpose: initiateSetup() only stores a PENDING
 * secret (`totp_enabled` stays false), so a user who scans the QR code
 * but never finishes (closes the tab, app crashes) has not silently put
 * their account into a broken 2FA state — confirmSetup() is what
 * actually flips totp_enabled to true, and only once the secret has
 * been proven to work.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(BACKUP_CODE_REPOSITORY) private readonly backupCodes: BackupCodeRepository,
    @Inject(AUDIT_LOG_REPOSITORY) private readonly auditLogs: AuditLogRepository,
    private readonly secrets: SecretsEncryptionService,
    private readonly totp: TotpService,
    // Optional so hand-built unit tests keep working; Nest always provides it.
    @Optional() @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens?: RefreshTokenRepository,
  ) {}

  /** Whether 2FA is currently enabled for this user — the only TOTP
   * state the frontend is ever allowed to see (never the secret, pending
   * or otherwise); used so the profile page can render "enable" vs
   * "disable" without needing a `totp_enabled` column exposed on the
   * general user profile/list endpoints. */
  async getStatus(db: Kysely<TenantDatabase>, userId: string): Promise<{ enabled: boolean }> {
    const state = await this.users.getTotpState(db, userId);
    return { enabled: state.enabled };
  }

  async initiateSetup(
    db: Kysely<TenantDatabase>,
    userId: string,
    email: string,
  ): Promise<{ secret: string; otpauthUri: string }> {
    const state = await this.users.getTotpState(db, userId);
    if (state.enabled) {
      throw new ConflictError('Two-factor authentication is already enabled for this account.', {
        code: 'TWO_FACTOR.ALREADY_ENABLED',
      });
    }

    const secret = this.totp.generateSecret();
    await this.users.setPendingTotpSecret(db, userId, this.secrets.encrypt(secret));

    return { secret, otpauthUri: this.totp.buildOtpauthUri(secret, email) };
  }

  async confirmSetup(
    db: Kysely<TenantDatabase>,
    userId: string,
    code: string,
  ): Promise<{ backupCodes: string[] }> {
    const state = await this.users.getTotpState(db, userId);
    if (state.enabled) {
      throw new ConflictError('Two-factor authentication is already enabled for this account.', {
        code: 'TWO_FACTOR.ALREADY_ENABLED',
      });
    }
    if (!state.secretEncrypted) {
      throw new ConflictError('No two-factor setup is in progress for this account — call setup first.', {
        code: 'TWO_FACTOR.SETUP_NOT_IN_PROGRESS',
      });
    }

    const secret = this.secrets.decrypt(state.secretEncrypted);
    if (!this.totp.verifyCode(secret, code)) {
      throw new AuthenticationError('Invalid verification code.', { code: 'AUTH.INVALID_VERIFICATION_CODE' });
    }

    await this.users.enableTotp(db, userId);

    const plainCodes = Array.from({ length: BACKUP_CODE_COUNT }, generateBackupCode);
    await this.backupCodes.replaceAll(
      db,
      userId,
      plainCodes.map((plainCode) => hashBackupCode(normalizeBackupCode(plainCode))),
    );

    await this.auditLogs.record(db, {
      userId,
      action: 'user.2fa_enabled',
      entityType: 'user',
      entityId: userId,
      metadata: {},
    });

    // Shown to the caller exactly once — neither this service nor the
    // database ever exposes them again after this call returns (only
    // their hashes are stored).
    return { backupCodes: plainCodes };
  }

  /**
   * An administrator turns 2FA off for someone who lost their phone and
   * their backup codes. The caller (UsersController) runs
   * UsersService.assertMayManage first, so only an Owner can do this to an Owner.
   */
  async adminReset(db: Kysely<TenantDatabase>, targetUserId: string, actingUserId: string): Promise<void> {
    const user = await this.users.findById(db, targetUserId);
    if (!user) throw entityNotFound('USER', targetUserId);
    await this.users.disableTotp(db, targetUserId);
    await this.backupCodes.deleteAllForUser(db, targetUserId);
    await this.auditLogs.record(db, {
      userId: actingUserId,
      action: 'user.2fa_reset',
      entityType: 'user',
      entityId: targetUserId,
      metadata: {},
    });
  }

  async disable(db: Kysely<TenantDatabase>, userId: string, currentPassword: string): Promise<void> {
    const user = await this.users.findById(db, userId);
    if (!user) throw entityNotFound('USER', userId);

    const authRecord = await this.users.findByEmailForAuth(db, user.email);
    if (!authRecord) throw entityNotFound('USER', userId);

    const { matches } = await verifySecret(currentPassword, authRecord.passwordHash);
    if (!matches) {
      throw new ConflictError('Current password is incorrect.', {
        code: 'USER.CURRENT_PASSWORD_INCORRECT',
      });
    }

    await this.users.disableTotp(db, userId);
    await this.backupCodes.deleteAllForUser(db, userId);
    // Every session ends with the second factor (security review 2026-12-09).
    await this.refreshTokens?.revokeAllForUser(db, userId);

    await this.auditLogs.record(db, {
      userId,
      action: 'user.2fa_disabled',
      entityType: 'user',
      entityId: userId,
      metadata: {},
    });
  }

  /**
   * Used only by AuthService's second login step (verifyTwoFactor) —
   * tries a live TOTP code first, then falls back to a single-use
   * backup code ("I lost my phone"). Returns false rather than throwing
   * on any failure; AuthService decides what that means for the login
   * attempt and audits it accordingly, the same separation already used
   * for AuthService.login()'s own password check.
   */
  async verifyLoginCode(db: Kysely<TenantDatabase>, userId: string, code: string): Promise<boolean> {
    const state = await this.users.getTotpState(db, userId);
    if (!state.enabled || !state.secretEncrypted) return false;

    const secret = this.secrets.decrypt(state.secretEncrypted);
    // A code works once: its step must be newer than the last one signed in with (security review 2026-12-09).
    const step = this.totp.matchStep(secret, code);
    if (step !== null) return this.users.recordTotpStep(db, userId, step);

    const normalized = normalizeBackupCode(code);
    if (normalized.length !== 8) return false;
    return this.backupCodes.consume(db, userId, hashBackupCode(normalized));
  }
}
