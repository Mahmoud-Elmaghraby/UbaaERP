import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Kysely, type Selectable, type Updateable } from 'kysely';
import type { CustomersTable, StaffUsersTable, StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';

export type CustomerRow = Selectable<CustomersTable>;
export type StaffRow = Selectable<StaffUsersTable>;
type Db = Kysely<StorefrontTenantDatabase>;

/** Kysely access to customers, customer_sessions and staff_users in one client's schema. */
@Injectable()
export class CustomerAccountsRepository {
  constructor(private readonly connections: StorefrontConnectionManager) {}

  db(tenant: ResolvedTenant): Db {
    return this.connections.getClient(tenant.schemaName);
  }

  // ---- customers ----

  findByPhone(db: Db, phone: string): Promise<CustomerRow | undefined> {
    return db.selectFrom('customers').selectAll().where('phone', '=', phone).executeTakeFirst();
  }

  findById(db: Db, id: string): Promise<CustomerRow | undefined> {
    return db.selectFrom('customers').selectAll().where('id', '=', id).executeTakeFirst();
  }

  /** Row-locked read inside a transaction, so two staff actions on one account never interleave. */
  findByIdForUpdate(db: Db, id: string): Promise<CustomerRow | undefined> {
    return db.selectFrom('customers').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  }

  list(db: Db, status?: CustomerRow['status']): Promise<CustomerRow[]> {
    // A deleted account is gone as far as staff are concerned (only its orders remain, as records).
    let q = db.selectFrom('customers').selectAll().where('status', '<>', 'deleted').orderBy('created_at', 'desc').limit(500);
    if (status) q = q.where('status', '=', status);
    return q.execute();
  }

  insert(db: Db, values: Insertable<CustomersTable>): Promise<CustomerRow> {
    return db.insertInto('customers').values(values).returningAll().executeTakeFirstOrThrow();
  }

  update(db: Db, id: string, values: Updateable<CustomersTable>): Promise<CustomerRow> {
    return db
      .updateTable('customers')
      .set({ ...values, updated_at: sql<Date>`now()` })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async activeBranchExists(db: Db, branchId: string): Promise<boolean> {
    const row = await db.selectFrom('branches').select('id').where('id', '=', branchId).where('active', '=', true).executeTakeFirst();
    return row !== undefined;
  }

  // ---- sessions ----

  /** One live session per (customer, device): signing in again on a device replaces its old session. */
  async openSession(db: Db, customerId: string, deviceId: string, refreshHash: string, expiresAt: Date): Promise<string> {
    return db.transaction().execute(async (trx) => {
      await trx
        .updateTable('customer_sessions')
        .set({ revoked_at: sql<Date>`now()` })
        .where('customer_id', '=', customerId)
        .where('device_id', '=', deviceId)
        .where('revoked_at', 'is', null)
        .execute();
      const row = await trx
        .insertInto('customer_sessions')
        .values({ customer_id: customerId, device_id: deviceId, refresh_hash: refreshHash, push_token: null, expires_at: expiresAt, revoked_at: null, previous_refresh_hash: null })
        .returning('id')
        .executeTakeFirstOrThrow();
      return row.id;
    });
  }

  findSessionByRefreshHash(db: Db, hash: string) {
    return db.selectFrom('customer_sessions').selectAll().where('refresh_hash', '=', hash).executeTakeFirst();
  }

  findSessionByPreviousHash(db: Db, hash: string) {
    return db.selectFrom('customer_sessions').selectAll().where('previous_refresh_hash', '=', hash).executeTakeFirst();
  }

  /** Compare-and-swap: false when another request rotated the same token first. */
  async rotateSession(db: Db, sessionId: string, oldHash: string, newHash: string, expiresAt: Date): Promise<boolean> {
    const result = await db
      .updateTable('customer_sessions')
      .set({ refresh_hash: newHash, previous_refresh_hash: oldHash, expires_at: expiresAt, last_seen_at: sql<Date>`now()` })
      .where('id', '=', sessionId)
      .where('refresh_hash', '=', oldHash)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows === 1n;
  }

  async revokeSession(db: Db, customerId: string, sessionId: string): Promise<boolean> {
    const result = await db
      .updateTable('customer_sessions')
      .set({ revoked_at: sql<Date>`now()` })
      .where('id', '=', sessionId)
      .where('customer_id', '=', customerId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows === 1n;
  }

  async revokeAllSessions(db: Db, customerId: string): Promise<void> {
    await db
      .updateTable('customer_sessions')
      .set({ revoked_at: sql<Date>`now()` })
      .where('customer_id', '=', customerId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  /** Every other phone signed in to the account (after a password change). */
  async revokeOtherSessions(db: Db, customerId: string, keepSessionId: string): Promise<void> {
    await db
      .updateTable('customer_sessions')
      .set({ revoked_at: sql<Date>`now()` })
      .where('customer_id', '=', customerId)
      .where('id', '<>', keepSessionId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  /**
   * Deleting an account: its phones (device ids, push tokens), favourites and unsent notifications go for good. Orders
   * stay — they are the shop's business records, already in its own system.
   */
  async deletePersonalData(db: Db, customerId: string): Promise<void> {
    await db.deleteFrom('customer_sessions').where('customer_id', '=', customerId).execute();
    await db.deleteFrom('customer_favourites').where('customer_id', '=', customerId).execute();
    await db.deleteFrom('notification_outbox').where('customer_id', '=', customerId).where('state', '=', 'pending').execute();
  }

  listLiveSessions(db: Db, customerId: string) {
    return db
      .selectFrom('customer_sessions')
      .select(['id', 'device_id', 'created_at', 'last_seen_at'])
      .where('customer_id', '=', customerId)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', sql<Date>`now()`)
      .orderBy('last_seen_at', 'desc')
      .execute();
  }

  // ---- staff ----

  findStaffByEmail(db: Db, email: string): Promise<StaffRow | undefined> {
    return db.selectFrom('staff_users').selectAll().where('email', '=', email).executeTakeFirst();
  }

  async updateStaffAttempts(db: Db, id: string, failedLogins: number, lockedUntil: Date | null): Promise<void> {
    await db.updateTable('staff_users').set({ failed_logins: failedLogins, locked_until: lockedUntil, updated_at: sql<Date>`now()` }).where('id', '=', id).execute();
  }
}
