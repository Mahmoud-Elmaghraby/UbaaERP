import type { BadgeProps } from '@erp-platform/ui';
import type { JournalEntryStatus } from '@erp-platform/contracts';

export const JOURNAL_ENTRY_STATUS_VARIANT: Record<JournalEntryStatus, NonNullable<BadgeProps['variant']>> = {
  draft: 'neutral',
  posted: 'info',
  cancelled: 'danger',
};

export function journalEntryStatusLabelKey(status: JournalEntryStatus): string {
  return `accounting.journalEntries.status.${status}`;
}

/**
 * 'payment_fx:<invoiceId>' → 'payment_fx' — the label key of a source reference type. The mirror
 * entry of a voided document ('<type>:void', migration 0141) has its own label: '<type>_void'.
 */
export function sourceRefKey(type: string): string {
  const base = type.split(':')[0]!;
  return type.endsWith(':void') ? `${base}_void` : base;
}

/** The document type behind a source reference type, for its page link ('payment_received:void' → 'payment_received'). */
export function sourceRouteKey(type: string): string {
  return type.split(':')[0]!;
}

/** The document types an automatic entry can come from (labels: accounting.journalEntries.sourceRef.<type>). */
export const JOURNAL_SOURCE_TYPES = [
  'sales_invoice',
  'sales_credit_note',
  'payment_received',
  'customer_refund',
  'financial_credit_note',
  'financial_debit_note',
  'cheque_collected',
  'cheque_bounced',
  'cheque_collected_reversal',
  'cheque_bounced_reversal',
  'channel_settlement',
  'pos_session',
  'purchase_invoice',
  'purchase_debit_note',
  'supplier_payment',
  'cheque_cleared',
  'cheque_cleared_reversal',
  'cheque_issued_bounced',
  'treasury_voucher',
  'treasury_opening_balance',
  'customer_opening_balance',
  'supplier_opening_balance',
  'stock_consumption',
  'stock_restoration',
  'inventory_goods_receipt',
  'inventory_purchase_return',
  'inventory_stock_adjustment',
  'inventory_stock_count',
  'inventory_opening_balance',
  'inventory_stock_transfer',
  'inventory_landed_cost',
  'fixed_asset_depreciation',
  'fixed_asset_disposal',
  'bank_statement_line',
  'payment_fx',
  'hr_loan',
  'hr_loan_repayment',
  'hr_payroll',
  'hr_payroll_payment',
  'commission_sheet',
  'commission_payment',
  // Migration 0161: fleet costs.
  'fleet_fuel_log',
  'fleet_station_bill',
  'fleet_service',
  'fleet_document',
  'fiscal_year_closing',
] as const;
