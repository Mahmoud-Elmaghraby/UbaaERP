import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountingPeriodDto } from '@erp-platform/contracts';

import { ApiError, apiGet, apiPost } from '../../../../lib/api-client';

/**
 * No create/update/delete — accounting_periods are generated only by
 * FiscalYearsService.create() (see the contract's own comment) and this controller
 * only lists and toggles open/closed. FiscalYearPeriodsView reads periods via
 * useFiscalYearPeriods() (GET /fiscal-years/:id/periods) rather than this list —
 * both resolve to the same rows, that one is the more specific/scoped read. The
 * close()/reopen() mutations below are the ones actually used, invalidating both
 * query shapes so either view picks up the change.
 */
export function useAccountingPeriods(fiscalYearId: string | null | undefined) {
  return useQuery({
    queryKey: ['accounting-periods', 'by-fiscal-year', fiscalYearId],
    queryFn: () => apiGet<AccountingPeriodDto[]>(`/accounting-periods?fiscalYearId=${fiscalYearId}`),
    enabled: Boolean(fiscalYearId),
  });
}

function usePeriodTransition(action: 'close' | 'reopen') {
  const queryClient = useQueryClient();
  return useMutation({
    /** `force` (close only): close despite drafts / pending or failed events (ACCOUNTING_PERIOD.HAS_PENDING). */
    mutationFn: ({ id, force }: { id: string; force?: boolean }) =>
      apiPost<AccountingPeriodDto>(`/accounting-periods/${id}/${action}${force ? '?force=true' : ''}`),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['accounting-periods'] });
      queryClient.invalidateQueries({ queryKey: ['fiscal-years', data.fiscalYearId, 'periods'] });
    },
  });
}

export function useClosePeriod() {
  return usePeriodTransition('close');
}

export function useReopenPeriod() {
  return usePeriodTransition('reopen');
}

/** What the API reports when a period still has unfinished accounting work (ACCOUNTING_PERIOD.HAS_PENDING). */
export interface PeriodPendingWork {
  drafts: number;
  pending: number;
  failed: number;
}

/** The counts behind an ACCOUNTING_PERIOD.HAS_PENDING refusal, or null for any other error. */
export function periodPendingWorkOf(error: unknown): PeriodPendingWork | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body as { code?: unknown; data?: Partial<PeriodPendingWork> } | null;
  if (body?.code !== 'ACCOUNTING_PERIOD.HAS_PENDING') return null;
  return { drafts: Number(body.data?.drafts ?? 0), pending: Number(body.data?.pending ?? 0), failed: Number(body.data?.failed ?? 0) };
}
