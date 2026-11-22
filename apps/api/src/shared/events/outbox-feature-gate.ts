import type { FeatureKey } from '../plans/feature-catalog';

/**
 * CLAUDE.md §2.6: "If a module is not enabled for a given tenant, its
 * events simply have no listener." Listeners are registered once for the
 * whole process, so "no listener" per tenant is enforced at delivery time:
 * a handler declared with `@OnOutboxEvent(event, { requiresFeature })`
 * becomes a no-op for any tenant where that feature is off (Plan ceiling
 * or Settings › Modules toggle) — the outbox row is still marked processed.
 *
 * Found 2026-10-08: with Accounting switched off, every invoice/payment
 * still reached the accounting listeners, which either posted journal
 * entries nobody asked for or failed on missing account mappings and
 * retried forever.
 *
 * Design decision (pre-go-live audit, 2026-11-20) — why a skipped event is
 * still consumed rather than left pending until the feature comes back:
 * the outbox status is per EVENT, not per listener. purchases.purchase_invoice
 * .posted, for instance, also drives the inventory cost correction; leaving
 * the row pending would re-run every other (non-idempotent) listener of that
 * event on each retry, and a tenant whose plan never had Accounting would
 * pile up every financial event forever. So the gate stays a consuming
 * no-op, and the loss it can cause is prevented where it starts instead:
 * FeatureTogglesService refuses to switch off a feature that gates outbox
 * handlers while events of those handlers are still pending / processing /
 * failed, and requires an explicit confirmation (the Modules tab explains
 * that documents recorded while it is off are never posted) otherwise.
 *
 * The checker is registered once at boot (OutboxFeatureGateRegistrar, in
 * PlansModule). Unregistered (plain unit tests constructing a listener
 * directly) means "enabled" — the handler runs as it always did.
 */
export interface OutboxFeatureChecker {
  isEnabledForSchema(schema: string, featureKey: FeatureKey): Promise<boolean>;
}

let checker: OutboxFeatureChecker | null = null;

export function registerOutboxFeatureChecker(next: OutboxFeatureChecker | null): void {
  checker = next;
}

export function isOutboxFeatureEnabled(schema: string, featureKey: FeatureKey): Promise<boolean> {
  return checker ? checker.isEnabledForSchema(schema, featureKey) : Promise.resolve(true);
}
