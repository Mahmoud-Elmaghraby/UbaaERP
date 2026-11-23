import type { BadgeProps } from '@erp-platform/ui';
import type { FinancialCreditNoteStatusDto } from '@erp-platform/contracts';

export const FINANCIAL_CREDIT_NOTE_STATUS_VARIANT: Record<FinancialCreditNoteStatusDto, NonNullable<BadgeProps['variant']>> = {
  draft: 'neutral',
  posted: 'info',
  cancelled: 'danger',
  voided: 'danger',
};

export const FINANCIAL_CREDIT_NOTES_PATH = '/sales/financial-credit-notes';

/** Both kinds of credit note share one list (الإشعارات الدائنة). */
export const CREDIT_NOTES_LIST_PATH = '/sales/sales-credit-notes';
