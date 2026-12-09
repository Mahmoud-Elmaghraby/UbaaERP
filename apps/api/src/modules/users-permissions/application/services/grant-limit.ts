import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { OWNER_ROLE_ID } from '../../../../database/tenant/well-known-ids';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import type { RoleRepository } from '../ports/role.repository';
import type { UserRepository } from '../ports/user.repository';

/**
 * Nobody hands out more than they hold (security review 2026-12-09): a user with users.manage or roles.manage could
 * otherwise give a role — their own included — every permission, so either right equalled everything but Owner.
 * An Owner may grant anything; anyone else only permissions their own role has. Read from the DB, not the token,
 * so a permission removed a minute ago can't still be passed on.
 */
export async function assertMayGrant(
  db: Kysely<TenantDatabase>,
  repositories: { roles: Pick<RoleRepository, 'findById'>; users: Pick<UserRepository, 'findById'> },
  actingUserId: string,
  permissionKeys: readonly string[],
): Promise<void> {
  if (permissionKeys.length === 0) return;
  const actor = await repositories.users.findById(db, actingUserId);
  if (actor?.roleId === OWNER_ROLE_ID) return;
  const own = new Set(actor ? ((await repositories.roles.findById(db, actor.roleId))?.permissionKeys ?? []) : []);
  const missing = [...new Set(permissionKeys)].filter((key) => !own.has(key)).sort();
  if (missing.length > 0) {
    throw new BusinessRuleError(`You can't grant permissions you don't have yourself: ${missing.join(', ')}.`, {
      code: 'ROLE.GRANT_EXCEEDS_OWN',
      params: { permissions: missing.join('، ') },
    });
  }
}
