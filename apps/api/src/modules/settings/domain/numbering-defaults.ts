/**
 * Default numbering for every document type the system issues. A new
 * tenant used to hit a raw 500 on its first invoice, receipt or journal
 * entry ("No numbering sequence configured") until someone created the
 * sequence by hand — found again while verifying inventory step 4 (every
 * automatic journal entry failed). NumberingSequencesService.allocateNext
 * now creates the tenant-wide sequence from this table on first use; a
 * tenant can still rename the prefix or reset the counter in
 * Settings › Numbering at any time, and a sequence it already defined is
 * never touched.
 */
export const DEFAULT_DOCUMENT_NUMBERING: Record<string, { prefix: string; paddingLength: number }> = {
  // Master data codes (used when a code is left empty)
  product: { prefix: 'ITM-', paddingLength: 5 },
  customer: { prefix: 'CUS-', paddingLength: 5 },
  supplier: { prefix: 'SUP-', paddingLength: 5 },
  employee: { prefix: 'EMP-', paddingLength: 4 },
  leave_request: { prefix: 'LV-', paddingLength: 5 },
  employee_loan: { prefix: 'LN-', paddingLength: 5 },
  loan_repayment: { prefix: 'LR-', paddingLength: 5 },
  payroll_run: { prefix: 'PR-', paddingLength: 5 },
  payroll_payment: { prefix: 'PP-', paddingLength: 5 },
  // Sales
  quotation: { prefix: 'QT-', paddingLength: 5 },
  sales_order: { prefix: 'SO-', paddingLength: 5 },
  delivery: { prefix: 'DN-', paddingLength: 5 },
  sales_invoice: { prefix: 'INV-', paddingLength: 5 },
  sales_return: { prefix: 'SR-', paddingLength: 5 },
  sales_credit_note: { prefix: 'CN-', paddingLength: 5 },
  payment_received: { prefix: 'RCV-', paddingLength: 5 },
  /** Migration 0157: reps' commission sheets and their treasury payments. */
  commission_sheet: { prefix: 'CS-', paddingLength: 5 },
  commission_payment: { prefix: 'CMP-', paddingLength: 5 },
  channel_settlement: { prefix: 'STL-', paddingLength: 5 },
  /** Migration 0160: maintenance records of the fleet. */
  vehicle_service: { prefix: 'MS-', paddingLength: 5 },
  vehicle: { prefix: 'VH-', paddingLength: 4 },
  /** Migration 0161: fill-ups and stations' bills. */
  vehicle_fuel_log: { prefix: 'FL-', paddingLength: 5 },
  fleet_station_bill: { prefix: 'SB-', paddingLength: 5 },
  /** Migration 0162: rented vehicles' contracts and their monthly charges. */
  fleet_rent_contract: { prefix: 'VR-', paddingLength: 5 },
  fleet_rent_charge: { prefix: 'RT-', paddingLength: 5 },
  /** Migration 0163: vehicle trips. */
  vehicle_trip: { prefix: 'TR-', paddingLength: 5 },
  customer_refund: { prefix: 'RFD-', paddingLength: 5 },
  financial_credit_note: { prefix: 'FCN-', paddingLength: 5 },
  // Purchases
  purchase_requisition: { prefix: 'PRQ-', paddingLength: 5 },
  request_for_quotation: { prefix: 'RFQ-', paddingLength: 5 },
  purchase_order: { prefix: 'PO-', paddingLength: 5 },
  goods_receipt: { prefix: 'GRN-', paddingLength: 5 },
  purchase_invoice: { prefix: 'PINV-', paddingLength: 5 },
  purchase_return: { prefix: 'PRT-', paddingLength: 5 },
  purchase_debit_note: { prefix: 'DBN-', paddingLength: 5 },
  financial_debit_note: { prefix: 'FDN-', paddingLength: 5 },
  supplier_payment: { prefix: 'PAY-', paddingLength: 5 },
  // Inventory
  stock_transfer: { prefix: 'TRF-', paddingLength: 5 },
  stock_adjustment: { prefix: 'ADJ-', paddingLength: 5 },
  stock_count: { prefix: 'CNT-', paddingLength: 5 },
  stock_opening: { prefix: 'OPN-', paddingLength: 5 },
  // Treasury
  treasury_expense: { prefix: 'EXP-', paddingLength: 5 },
  treasury_income: { prefix: 'INC-', paddingLength: 5 },
  treasury_transfer: { prefix: 'TRS-', paddingLength: 5 },
  // Accounting
  journal_entry: { prefix: 'JE-', paddingLength: 6 },
};
