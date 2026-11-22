import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AmortisationRunResultDto,
  AmortisationScheduleDetailDto,
  AmortisationScheduleDto,
  SaveAmortisationScheduleDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../../lib/api-client';

const SCHEDULES = ['amortisation-schedules'];

/** Releases show up in the journal and every report. */
function invalidateAll(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: SCHEDULES });
  void queryClient.invalidateQueries({ queryKey: ['journal-entries'] });
  void queryClient.invalidateQueries({ queryKey: ['accounting-reports'] });
}

export function useAmortisationSchedules() {
  return useQuery({ queryKey: SCHEDULES, queryFn: () => apiGet<AmortisationScheduleDto[]>('/amortisation-schedules') });
}

export function useAmortisationSchedule(id: string | undefined) {
  return useQuery({
    queryKey: [...SCHEDULES, id],
    queryFn: () => apiGet<AmortisationScheduleDetailDto>(`/amortisation-schedules/${id}`),
    enabled: Boolean(id),
  });
}

export function useSaveAmortisationSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: SaveAmortisationScheduleDto }) =>
      id
        ? apiPatch<AmortisationScheduleDetailDto>(`/amortisation-schedules/${id}`, input)
        : apiPost<AmortisationScheduleDetailDto>('/amortisation-schedules', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SCHEDULES }),
  });
}

export function useActivateAmortisationSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost<AmortisationScheduleDetailDto>(`/amortisation-schedules/${id}/activate`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SCHEDULES }),
  });
}

export function useCancelAmortisationSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost<AmortisationScheduleDetailDto>(`/amortisation-schedules/${id}/cancel`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SCHEDULES }),
  });
}

export function useDeleteAmortisationSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/amortisation-schedules/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SCHEDULES }),
  });
}

export function usePostDueAmortisation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (scheduleId?: string) =>
      apiPost<AmortisationRunResultDto>('/amortisation-schedules/post-due', scheduleId ? { scheduleId } : {}),
    onSuccess: () => invalidateAll(queryClient),
  });
}
