import { Injectable } from '@nestjs/common';
import type {
  SfApproveCustomerInput,
  SfCustomerStatus,
  SfInviteCustomerInput,
  SfInviteIssuedDto,
  SfPanelCustomerDto,
  SfResetIssuedDto,
} from '@erp-platform/contracts';
import { AppError, isUniqueViolation } from '../../../shared/errors/app-error';
import { hashSecret, newInviteCode } from '../../../shared/auth/secrets';
import type { AuthenticatedStaff } from '../../../shared/tenancy/request-context';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { ConnectorRegistry } from '../../connectors/connector-registry';
import { CatalogSyncService } from '../../catalog/application/catalog-sync.service';
import { canApply, inviteExpiry, resetExpiry, type StaffAction } from '../domain/account-policy';
import { CustomerAccountsRepository, type CustomerRow } from '../infrastructure/customer-accounts.repository';

type Db = ReturnType<CustomerAccountsRepository['db']>;

/**
 * Staff side of the customers realm (plan §6): invite with a one-time code, approve + link or reject a sign-up,
 * disable / re-enable. Linking is always a staff decision — never automatic by phone, since no SMS check exists and
 * anyone could type a known shop's number (owner 2026-12-11).
 */
@Injectable()
export class CustomerAdminService {
  constructor(
    private readonly repo: CustomerAccountsRepository,
    private readonly connectors: ConnectorRegistry,
    private readonly catalogSync: CatalogSyncService,
  ) {}

  async list(tenant: ResolvedTenant, status?: SfCustomerStatus): Promise<SfPanelCustomerDto[]> {
    return (await this.repo.list(this.repo.db(tenant), status)).map(toPanelDto);
  }

  async invite(tenant: ResolvedTenant, staff: AuthenticatedStaff, input: SfInviteCustomerInput): Promise<SfInviteIssuedDto> {
    const db = this.repo.db(tenant);
    await this.assertBranch(db, input.defaultBranchId);
    const priceListRef = await this.sourcePriceList(tenant, input.sourceCustomerId);
    const code = newInviteCode();
    const expiresAt = inviteExpiry(new Date());
    try {
      const row = await this.repo.insert(db, {
        phone: input.phone,
        name: input.name,
        shop_name: input.shopName,
        origin: 'invite',
        status: 'invited',
        source_customer_id: input.sourceCustomerId,
        price_list_ref: priceListRef,
        default_branch_id: input.defaultBranchId,
        password_hash: null,
        invite_code_hash: await hashSecret(code),
        invite_expires_at: expiresAt,
        approved_by: staff.id,
        approved_at: new Date(),
        rejected_reason: null,
        locked_until: null,
      });
      await this.catalogSync.loadPriceListIfMissing(tenant, priceListRef);
      return { customerId: row.id, inviteCode: code, expiresAt };
    } catch (err) {
      throw linkConflict(err);
    }
  }

  /** A new code for an invite not yet accepted (lost or expired); the old code stops working. */
  async reinvite(tenant: ResolvedTenant, customerId: string): Promise<SfInviteIssuedDto> {
    const code = newInviteCode();
    const expiresAt = inviteExpiry(new Date());
    const codeHash = await hashSecret(code);
    await this.transition(tenant, customerId, 'reinvite', (db, c) =>
      this.repo.update(db, c.id, { invite_code_hash: codeHash, invite_expires_at: expiresAt, failed_logins: 0, locked_until: null }),
    );
    return { customerId, inviteCode: code, expiresAt };
  }

  /**
   * Forgot password (owner 2026-12-13, no SMS): a one-time code for an active customer, handed over by staff. The old
   * password keeps working until the code is used; a new code replaces an unused one.
   */
  async resetPassword(tenant: ResolvedTenant, customerId: string): Promise<SfResetIssuedDto> {
    const code = newInviteCode();
    const expiresAt = resetExpiry(new Date());
    const codeHash = await hashSecret(code);
    await this.transition(tenant, customerId, 'resetPassword', (db, c) =>
      this.repo.update(db, c.id, { reset_code_hash: codeHash, reset_expires_at: expiresAt, failed_logins: 0, locked_until: null }),
    );
    return { customerId, resetCode: code, expiresAt };
  }

  async approve(tenant: ResolvedTenant, staff: AuthenticatedStaff, customerId: string, input: SfApproveCustomerInput): Promise<SfPanelCustomerDto> {
    const priceListRef = await this.sourcePriceList(tenant, input.sourceCustomerId);
    try {
      const approved = await this.transition(tenant, customerId, 'approve', async (db, c) => {
        await this.assertBranch(db, input.defaultBranchId);
        return this.repo.update(db, c.id, {
          status: 'active',
          source_customer_id: input.sourceCustomerId,
          price_list_ref: priceListRef,
          default_branch_id: input.defaultBranchId,
          approved_by: staff.id,
          approved_at: new Date(),
        });
      });
      await this.catalogSync.loadPriceListIfMissing(tenant, priceListRef);
      return approved;
    } catch (err) {
      throw linkConflict(err);
    }
  }

  reject(tenant: ResolvedTenant, customerId: string, reason: string): Promise<SfPanelCustomerDto> {
    return this.transition(tenant, customerId, 'reject', (db, c) => this.repo.update(db, c.id, { status: 'rejected', rejected_reason: reason }));
  }

  disable(tenant: ResolvedTenant, customerId: string): Promise<SfPanelCustomerDto> {
    return this.transition(tenant, customerId, 'disable', async (db, c) => {
      const row = await this.repo.update(db, c.id, { status: 'disabled' });
      await this.repo.revokeAllSessions(db, c.id);
      return row;
    });
  }

  /** Back to active only if the account was complete (linked, password set); otherwise staff must re-invite. */
  enable(tenant: ResolvedTenant, customerId: string): Promise<SfPanelCustomerDto> {
    return this.transition(tenant, customerId, 'enable', (db, c) => {
      if (!c.password_hash || !c.source_customer_id || !c.default_branch_id) throw new AppError(409, 'account_incomplete');
      return this.repo.update(db, c.id, { status: 'active', failed_logins: 0, locked_until: null });
    });
  }

  private async transition(
    tenant: ResolvedTenant,
    customerId: string,
    action: StaffAction,
    apply: (db: Db, current: CustomerRow) => Promise<CustomerRow>,
  ): Promise<SfPanelCustomerDto> {
    const row = await this.repo
      .db(tenant)
      .transaction()
      .execute(async (trx) => {
        const current = await this.repo.findByIdForUpdate(trx, customerId);
        if (!current || current.status === 'deleted') throw new AppError(404, 'customer_not_found');
        if (!canApply(action, current.status)) throw new AppError(409, 'invalid_status', { status: current.status });
        return apply(trx, current);
      });
    return toPanelDto(row);
  }

  /** The source must know the customer (and not have switched it off); its price list is kept for pricing. */
  private async sourcePriceList(tenant: ResolvedTenant, sourceCustomerId: string): Promise<string | null> {
    const context = await (await this.connectors.forTenant(tenant)).getCustomerContext(sourceCustomerId);
    if (!context || !context.active) throw new AppError(422, 'unknown_source_customer');
    return context.priceListRef;
  }

  private async assertBranch(db: Db, branchId: string): Promise<void> {
    if (!(await this.repo.activeBranchExists(db, branchId))) throw new AppError(422, 'unknown_branch');
  }
}

function linkConflict(err: unknown): unknown {
  if (isUniqueViolation(err, 'customers_source_customer_uq')) return new AppError(409, 'source_customer_already_linked');
  if (isUniqueViolation(err, 'customers_phone_key')) return new AppError(409, 'phone_taken');
  return err;
}

export function toPanelDto(c: CustomerRow): SfPanelCustomerDto {
  return {
    id: c.id,
    phone: c.phone,
    name: c.name,
    shopName: c.shop_name,
    origin: c.origin,
    // Never reached for a deleted account (listing and every staff action skip it); typed for completeness.
    status: c.status === 'deleted' ? 'disabled' : c.status,
    sourceCustomerId: c.source_customer_id,
    defaultBranchId: c.default_branch_id,
    inviteExpiresAt: c.invite_expires_at,
    createdAt: c.created_at,
  };
}
