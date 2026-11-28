/**
 * Shape of the ACCESS token payload (AuthService.issueTokens signs this;
 * JwtStrategy.validate returns it verbatim as request.user). Permissions
 * are baked in at sign time — see PermissionsGuard's class comment for
 * the staleness trade-off this implies. `features` is the same idea,
 * one level up: the tenant's plan-granted feature keys (Layer 1, see
 * ../plans/feature-catalog.ts). `disabledFeatures` is Layer 2
 * (claude/platform-flexibility-strategy.md) — the feature keys this
 * tenant has explicitly turned off for themselves (Settings' "Modules"
 * tab), a small array since most tenants disable nothing. Both are read
 * by PlanFeatureGuard.
 */
export interface JwtAccessPayload {
  sub: string;
  schema: string;
  roleId: string;
  permissions: string[];
  features: string[];
  disabledFeatures: string[];
  /**
   * Migration 0130: the branches this user is limited to (user_branch_access). Empty or absent
   * = every branch (an Owner, or a user given no branch). Enforced by BranchAccessInterceptor.
   */
  branchIds?: string[];
  /**
   * Migration 0146 (gap #61): present only for a user limited to their own sales records (no
   * 'sales.view_all'); repId is their linked sales rep, null when none. Enforced by
   * SalesScopeInterceptor. Like branchIds, a change needs a new login.
   */
  salesScope?: { repId: string | null };
}
