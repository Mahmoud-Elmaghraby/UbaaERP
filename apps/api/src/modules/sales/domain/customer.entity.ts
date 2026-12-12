/**
 * Customer (master doc §10, step 4 — Sales). Foundational entity: every
 * later Sales document (quotations, sales orders, deliveries, sales
 * invoices, payments received) references one. Mirror image of Supplier
 * in Purchases — see that entity's file comment for the shared field
 * rationale; `customerType` is the one field with no Supplier
 * equivalent (see migration 0039's comment for why).
 */
export type CustomerType = 'business' | 'individual';

export interface Customer {
  id: string;
  name: string;
  code: string;
  /** Drives e-invoice vs e-receipt at the ETA integration stage (claude/sales-einvoice-spike.md §1) — not used by anything yet. */
  customerType: CustomerType;
  contactPerson: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  taxNumber: string | null;
  /** Migration 0091 — withholding (خصم من المنبع) rule applied by default on this party's invoices. */
  withholdingTaxRuleId: string | null;
  /** ISO 4217 currency this customer is normally billed in. */
  defaultCurrency: string;
  /** Net-terms convention (e.g. 30 = "net 30"). Null = no standing terms recorded. */
  paymentTermsDays: number | null;
  notes: string | null;
  isActive: boolean;
  /**
   * POS feature Stage 2 (claude/sales-pos-research.md) — marks the one
   * "Walk-in / Cash Customer" row per tenant that POS defaults new sales
   * to. Seeded by walk-in-customer-seed.ts, never settable through
   * CreateCustomerInput/UpdateCustomerInput — deliberately absent from
   * both. CustomersService.delete() rejects deleting one.
   */
  isSystemDefault: boolean;
  /** Migration 0102 — default price list; null = the items' normal prices. */
  priceListId: string | null;
  /** Migration 0110 — default sales rep. */
  salesRepId: string | null;
  /** Migration 0135 — customer group (its receivable account, if it has one). */
  customerGroupId: string | null;
  /** Migration 0109 — credit limit in minor units of defaultCurrency; null = unlimited. */
  creditLimitMinor: bigint | null;
  /** Migration 0172 — storefront minimum order in minor units of defaultCurrency; null = the shop default. */
  minimumOrderMinor: bigint | null;
  customFields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCustomerInput {
  name: string;
  /** Empty → the next "customer" number. */
  code?: string;
  customerType?: CustomerType;
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  taxNumber?: string | null;
  withholdingTaxRuleId?: string | null;
  defaultCurrency: string;
  paymentTermsDays?: number | null;
  notes?: string | null;
  isActive?: boolean;
  priceListId?: string | null;
  salesRepId?: string | null;
  customerGroupId?: string | null;
  creditLimitMinor?: bigint | null;
  minimumOrderMinor?: bigint | null;
  customFields?: Record<string, unknown>;
}

export interface UpdateCustomerInput {
  name?: string;
  code?: string;
  customerType?: CustomerType;
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  taxNumber?: string | null;
  withholdingTaxRuleId?: string | null;
  defaultCurrency?: string;
  paymentTermsDays?: number | null;
  notes?: string | null;
  isActive?: boolean;
  priceListId?: string | null;
  salesRepId?: string | null;
  customerGroupId?: string | null;
  creditLimitMinor?: bigint | null;
  minimumOrderMinor?: bigint | null;
  customFields?: Record<string, unknown>;
}
