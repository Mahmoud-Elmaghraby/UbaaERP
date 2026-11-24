import type { BadgeProps } from '@erp-platform/ui';
import type { FinancialDebitNoteStatusDto } from '@erp-platform/contracts';

export const FINANCIAL_DEBIT_NOTE_STATUS_VARIANT: Record<FinancialDebitNoteStatusDto, NonNullable<BadgeProps['variant']>> = {
  draft: 'neutral',
  posted: 'info',
  cancelled: 'danger',
  voided: 'danger',
};

export const FINANCIAL_DEBIT_NOTES_PATH = '/purchases/financial-debit-notes';

/** Both kinds of debit note share one list. */
export const CREDIT_NOTES_LIST_PATH = '/purchases/debit-notes';
