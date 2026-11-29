import type { BadgeProps } from '@erp-platform/ui';
import type { SupplierPaymentStatusDto } from '@erp-platform/contracts';

export const SUPPLIER_PAYMENT_STATUS_VARIANT: Record<SupplierPaymentStatusDto, NonNullable<BadgeProps['variant']>> = {
  draft: 'neutral',
  posted: 'info',
  cancelled: 'danger',
  voided: 'danger',
  /** Migration 0156 (gap #46): our cheque bounced. */
  bounced: 'danger',
};

export function supplierPaymentStatusLabelKey(status: SupplierPaymentStatusDto): string {
  return `purchases.supplierPayments.status.${status}`;
}

export const SUPPLIER_PAYMENTS_PATH = '/purchases/supplier-payments';
