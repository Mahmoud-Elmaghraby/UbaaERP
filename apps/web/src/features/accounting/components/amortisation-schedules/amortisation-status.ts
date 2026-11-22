import type { AmortisationLineDto, AmortisationScheduleDto } from '@erp-platform/contracts';

export const AMORTISATION_STATUS_VARIANT: Record<AmortisationScheduleDto['status'], 'success' | 'neutral' | 'warning' | 'info'> = {
  draft: 'neutral',
  active: 'success',
  completed: 'info',
  cancelled: 'warning',
};

export const AMORTISATION_LINE_VARIANT: Record<AmortisationLineDto['status'], 'success' | 'neutral' | 'warning' | 'info' | 'danger'> = {
  scheduled: 'neutral',
  due: 'warning',
  failed: 'danger',
  in_review: 'info',
  posted: 'success',
};
