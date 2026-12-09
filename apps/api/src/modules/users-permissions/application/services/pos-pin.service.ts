import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { findMatchingSecret, verifySecret } from '../../../../shared/auth/password-hash';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { BusinessRuleError, ConflictError } from '../../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { SUPERVISE_PERMISSION, assertValidPin, hashPin } from '../../../../shared/auth/supervisor-approval';

/**
 * A supervisor's own POS approval PIN (migration 0113). Set and removed by
 * the user themself, behind their password. Two supervisors can't share a
 * PIN (the till identifies the approver by the PIN alone).
 *
 * "PIN taken" tells the user that some supervisor uses that PIN, so it is an oracle for the PINs that approve voids
 * and discounts at the till. A user gets MAX_TAKEN such answers per TAKEN_WINDOW_MS; after that setting a PIN is
 * refused until the window passes (a real collision is about 1 in 10,000 per supervisor, so nobody honest hits it;
 * scanning 10,000 PINs at 3 a day takes years). Security review 2026-12-09.
 */
const MAX_TAKEN = 3;
const TAKEN_WINDOW_MS = 24 * 60 * 60_000;

@Injectable()
export class PosPinService {
  private readonly taken = new Map<string, { count: number; since: number }>();

  async status(db: Kysely<TenantDatabase>, userId: string, permissions: readonly string[]): Promise<{ canSupervise: boolean; hasPin: boolean }> {
    const row = await db.selectFrom('users').select('pos_pin_hash').where('id', '=', userId).executeTakeFirst();
    if (!row) throw entityNotFound('USER', userId);
    return { canSupervise: permissions.includes(SUPERVISE_PERMISSION), hasPin: row.pos_pin_hash !== null };
  }

  async set(db: Kysely<TenantDatabase>, userId: string, pin: string, currentPassword: string): Promise<void> {
    assertValidPin(pin);
    const now = Date.now();
    const seen = this.taken.get(userId);
    const recent = seen && now - seen.since < TAKEN_WINDOW_MS ? seen : undefined;
    if (recent && recent.count >= MAX_TAKEN) {
      throw new BusinessRuleError('Too many PINs already in use were tried — try again tomorrow or ask an admin.', {
        code: 'POS_APPROVAL.PIN_SET_LOCKED',
      });
    }
    await this.assertPassword(db, userId, currentPassword);
    const others = await db
      .selectFrom('users')
      .select('pos_pin_hash')
      .where('id', '!=', userId)
      .where('pos_pin_hash', 'is not', null)
      .execute();
    if (await findMatchingSecret(pin, others.map((other) => ({ hash: other.pos_pin_hash })))) {
      this.taken.set(userId, { count: (recent?.count ?? 0) + 1, since: recent?.since ?? now });
      throw new ConflictError('Another user already uses this PIN — choose a different one.', { code: 'POS_APPROVAL.PIN_TAKEN' });
    }
    await db.updateTable('users').set({ pos_pin_hash: await hashPin(pin), updated_at: new Date() }).where('id', '=', userId).execute();
  }

  async remove(db: Kysely<TenantDatabase>, userId: string, currentPassword: string): Promise<void> {
    await this.assertPassword(db, userId, currentPassword);
    await db.updateTable('users').set({ pos_pin_hash: null, updated_at: new Date() }).where('id', '=', userId).execute();
  }

  private async assertPassword(db: Kysely<TenantDatabase>, userId: string, password: string): Promise<void> {
    const row = await db.selectFrom('users').select('password_hash').where('id', '=', userId).executeTakeFirst();
    if (!row) throw entityNotFound('USER', userId);
    if (!(await verifySecret(password, row.password_hash)).matches) {
      throw new ConflictError('Current password is incorrect.', { code: 'USER.CURRENT_PASSWORD_INCORRECT' });
    }
  }
}
