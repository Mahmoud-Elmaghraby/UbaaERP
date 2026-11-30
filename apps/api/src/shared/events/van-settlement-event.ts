/**
 * The rep's van settlement (migration 0159), written by Inventory's VanSettlementsService to the outbox in
 * the same transaction as its approval / void (CLAUDE.md §2.7). Shared so Accounting and HR listen without
 * importing Inventory (§2.6).
 *
 * 'inventory.van_settlement.approved' → Accounting posts ONE entry for the whole settlement:
 *   hand-over              Dr hand-over box                 / Cr rep's box
 *   cash shortage — rep    Dr employee advances (employee)  / Cr rep's box
 *   cash shortage — expense Dr cash over / short (56)       / Cr rep's box
 *   cash shortage — paid   Dr hand-over box                 / Cr rep's box
 *   cash surplus           Dr rep's box                     / Cr cash over / short
 *   stock shortage — rep   Dr employee advances (charge)    / Cr inventory (cost) / Cr other income (charge − cost)
 *   stock shortage — paid  Dr hand-over box (charge)        / Cr inventory (cost) / Cr other income (charge − cost)
 *   stock shortage — expense Dr van-shortage reason account / Cr inventory
 *   stock surplus          Dr inventory                     / Cr van-shortage reason account
 * (a charge below cost debits the reason account with the gap instead of crediting other income).
 * 'inventory.van_settlement.voided' → Accounting mirrors that entry on the void date.
 * 'inventory.van_settlement.charged_to_rep' → HR records the loan (no treasury; installments from salary).
 * 'inventory.van_settlement.loan_withdrawn' → HR voids that loan (the settlement checked nothing was paid).
 */
export const VAN_SETTLEMENT_APPROVED = 'inventory.van_settlement.approved';
export const VAN_SETTLEMENT_VOIDED = 'inventory.van_settlement.voided';
export const VAN_SETTLEMENT_CHARGED_TO_REP = 'inventory.van_settlement.charged_to_rep';
export const VAN_SETTLEMENT_LOAN_WITHDRAWN = 'inventory.van_settlement.loan_withdrawn';

export type VanShortageTreatment = 'rep' | 'expense' | 'paid';

export interface VanSettlementApprovedMetadata {
  number: string;
  date: string;
  currency: string;
  repName: string;
  branchId: string | null;
  employeeId: string | null;
  /** The rep's box (null when the settlement has no cash part). */
  cashTreasuryId: string | null;
  handOverTreasuryId: string | null;
  handOverMinorUnits: string;
  /** counted − expected: − shortage, + surplus. */
  cashDifferenceMinorUnits: string;
  cashTreatment: VanShortageTreatment | null;
  stockTreatment: VanShortageTreatment | null;
  /** The «عجز عربيات المناديب» reason's own account (null = the default inventory-differences account). */
  reasonAccountId: string | null;
  /** Per variant: shortage cost (positive) and surplus cost (positive). */
  stock: { productVariantId: string; shortageCostMinorUnits: string; surplusCostMinorUnits: string }[];
  /** Total shortage charged to the rep / paid in (equals the shortage cost when priced at cost). */
  stockChargeMinorUnits: string;
}

export interface VanSettlementVoidedMetadata {
  number: string;
  voidDate: string;
  reason: string;
}

export interface VanSettlementChargedMetadata {
  settlementId: string;
  number: string;
  date: string;
  employeeId: string;
  currency: string;
  amountMinorUnits: string;
  installments: number;
  /** 'YYYY-MM-01'. */
  firstMonth: string;
  reason: string;
}

export interface VanSettlementLoanWithdrawnMetadata {
  settlementId: string;
  number: string;
  voidDate: string;
  reason: string;
}
