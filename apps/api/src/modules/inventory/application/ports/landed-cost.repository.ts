import type { Kysely } from 'kysely';
import type { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import type { LandedCost, LandedCostAllocation, LandedCostAllocationMethod } from '../../domain/landed-cost.entity';

export interface CreateLandedCostHeaderInput {
  totalCost: Money;
  allocationMethod: LandedCostAllocationMethod;
  referenceType?: string | null;
  referenceId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  sourcePurchaseInvoiceLineId?: string | null;
}

export interface CreateLandedCostAllocationInput {
  landedCostId: string;
  stockMovementId: string;
  productVariantId: string;
  locationId: string;
  warehouseId: string;
  allocatedAmount: Money;
  expensedAmount: Money;
  resultingAverageCost: Money;
  onHandAtApply: number;
}

export interface LandedCostRepository {
  list(db: Kysely<TenantDatabase>): Promise<LandedCost[]>;
  /** One page with its allocations, newest first (gap #59): allocation-method tabs, cost totals of the whole result. */
  listPage(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<LandedCost>>;
  findById(db: Kysely<TenantDatabase>, id: string): Promise<LandedCost | null>;
  /** Creates the header row only — allocations are added one at a time via createAllocation(), in the same transaction. */
  createHeader(db: Kysely<TenantDatabase>, input: CreateLandedCostHeaderInput): Promise<LandedCost>;
  createAllocation(db: Kysely<TenantDatabase>, input: CreateLandedCostAllocationInput): Promise<LandedCostAllocation>;
  /** Marks it voided unless it already is; false = it was (a concurrent void). */
  markVoided(
    db: Kysely<TenantDatabase>,
    id: string,
    input: { date: string; reason: string; by: string | null },
  ): Promise<boolean>;
}

export const LANDED_COST_REPOSITORY = Symbol('LANDED_COST_REPOSITORY');
