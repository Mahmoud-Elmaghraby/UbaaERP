import type { PurchaseInvoiceStatusDto } from '@erp-platform/contracts';
import type { BadgeProps } from '@erp-platform/ui';

/** Standard document-status colors (claude/ui-redesign-plan.md): draft → neutral,
 * posted → info, cancelled → danger. */
export const PURCHASE_INVOICE_STATUS_VARIANT: Record<
  PurchaseInvoiceStatusDto,
  NonNullable<BadgeProps['variant']>
> = {
  draft: 'neutral',
  posted: 'info',
  cancelled: 'danger',
};

export function purchaseInvoiceStatusLabelKey(status: PurchaseInvoiceStatusDto): string {
  return `purchases.purchaseInvoices.status.${status}`;
}

/** A draft's temporary reference (gap #73, migration 0152): DRAFT-000012 until posting gives the official number. */
const DRAFT_REFERENCE = /^DRAFT-0*(\d+)$/;

/** The invoice number as shown: a draft's temporary reference reads «مسودة 12». */
export function purchaseInvoiceNumberLabel(invoiceNumber: string, t: (key: string, options?: Record<string, unknown>) => string): string {
  const draft = DRAFT_REFERENCE.exec(invoiceNumber);
  return draft ? t('purchases.purchaseInvoices.draftReference', { number: draft[1] }) : invoiceNumber;
}
