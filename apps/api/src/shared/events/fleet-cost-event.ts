/**
 * Fleet costs (migration 0161), written by the Fleet module to the outbox in the same transaction as the
 * document (CLAUDE.md §2.7). Shared so Accounting listens without importing Fleet (§2.6); Fleet never calls
 * Treasury or Accounting.
 *
 * 'fleet.cost.posted' → Accounting posts one entry, dated the document's date, on the document's branch:
 *   Dr each line's expense item account (with the vehicle's cost centre)
 *   Cr the treasury's account                       — paid from a treasury (fuel, maintenance, renewal)
 *   Cr accounts payable naming the supplier          — on account (a station's bill, a workshop, an issuer)
 * 'fleet.cost.voided' → Accounting mirrors that entry on the void date (the payables line keeps its supplier,
 *   so the supplier's statement is reversed too).
 *
 * A fill-up on account posts nothing by itself: its station's bill does. A rented vehicle's month (migration 0162,
 * 'rent_charge') posts Dr the rent item on the vehicle's cost centre / Cr payables naming the lessor.
 */
export const FLEET_COST_POSTED = 'fleet.cost.posted';
export const FLEET_COST_VOIDED = 'fleet.cost.voided';

export type FleetCostDocument = 'fuel_log' | 'station_bill' | 'service' | 'document' | 'rent_charge';

/** sourceReferenceType of each document's entry (the mirror is '<type>:void'). */
export const FLEET_COST_SOURCE_TYPES: Record<FleetCostDocument, string> = {
  fuel_log: 'fleet_fuel_log',
  station_bill: 'fleet_station_bill',
  service: 'fleet_service',
  document: 'fleet_document',
  rent_charge: 'fleet_rent_charge',
};

/** Outbox entityType of each document. */
export const FLEET_COST_ENTITY_TYPES: Record<FleetCostDocument, string> = {
  fuel_log: 'vehicle_fuel_log',
  station_bill: 'fleet_station_bill',
  service: 'vehicle_service',
  document: 'vehicle_document',
  rent_charge: 'vehicle_rent_charge',
};

export type FleetCostCredit = { kind: 'treasury'; treasuryId: string } | { kind: 'supplier'; supplierId: string };

export interface FleetCostLine {
  /** The treasury expense item and its chart account at posting time (null account → Accounting reports it). */
  categoryId: string | null;
  categoryName: string | null;
  categoryAccountId: string | null;
  /** The vehicle's cost centre (null for a person's licence with no vehicle). */
  costCenterId: string | null;
  amountMinorUnits: string;
  description: string | null;
}

export interface FleetCostPostedMetadata {
  document: FleetCostDocument;
  number: string;
  date: string;
  branchId: string | null;
  currency: string;
  description: string;
  credit: FleetCostCredit;
  lines: FleetCostLine[];
}

export interface FleetCostVoidedMetadata {
  document: FleetCostDocument;
  number: string;
  voidDate: string;
  reason: string;
}
