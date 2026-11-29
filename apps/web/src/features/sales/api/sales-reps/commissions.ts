import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AdjustCommissionLineDto,
  CommissionDocumentDto,
  CommissionPlanDto,
  CommissionSheetDto,
  CommissionSheetQueryDto,
  CommissionSheetSummaryDto,
  CopyRepTargetsDto,
  CreateCommissionSheetDto,
  PayCommissionsDto,
  RepTargetsDto,
  SaveCommissionPlanDto,
  SaveRepTargetsDto,
  VoidCommissionDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../../../../lib/api-client';

/** Reps' commissions (migration 0157): plans, monthly targets, commission sheets. */
const KEY = ['commissions'] as const;

function useInvalidate() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: KEY }),
      queryClient.invalidateQueries({ queryKey: ['sales-reps'] }),
      queryClient.invalidateQueries({ queryKey: ['treasury'] }),
      queryClient.invalidateQueries({ queryKey: ['hr'] }),
    ]);
}

export function useCommissionPlans(enabled = true) {
  return useQuery({ queryKey: [...KEY, 'plans'], queryFn: () => apiGet<CommissionPlanDto[]>('/commission-plans'), enabled });
}

export function useSaveCommissionPlan() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: SaveCommissionPlanDto }) =>
      id ? apiPut<CommissionPlanDto>(`/commission-plans/${id}`, input) : apiPost<CommissionPlanDto>('/commission-plans', input),
    onSuccess: invalidate,
  });
}

export function useDeleteCommissionPlan() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiDelete<void>(`/commission-plans/${id}`), onSuccess: invalidate });
}

export function useRepTargets(month: string) {
  return useQuery({
    queryKey: [...KEY, 'targets', month],
    queryFn: () => apiGet<RepTargetsDto>(`/commission-targets?month=${month}`),
    enabled: /^\d{4}-\d{2}$/.test(month),
  });
}

export function useSaveRepTargets() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: SaveRepTargetsDto) => apiPut<RepTargetsDto>('/commission-targets', input), onSuccess: invalidate });
}

export function useCopyRepTargets() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: CopyRepTargetsDto) => apiPost<RepTargetsDto>('/commission-targets/copy', input), onSuccess: invalidate });
}

export function useCommissionSheets(query: CommissionSheetQueryDto) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, String(value));
  return useQuery({
    queryKey: [...KEY, 'sheets', query],
    queryFn: () => apiGet<CommissionSheetSummaryDto[]>(`/commission-sheets?${params.toString()}`),
  });
}

export function useCommissionSheet(id: string | undefined) {
  return useQuery({ queryKey: [...KEY, 'sheet', id], queryFn: () => apiGet<CommissionSheetDto>(`/commission-sheets/${id}`), enabled: !!id });
}

export function useCommissionLineDocuments(sheetId: string, lineId: string | null) {
  return useQuery({
    queryKey: [...KEY, 'sheet', sheetId, 'documents', lineId],
    queryFn: () => apiGet<CommissionDocumentDto[]>(`/commission-sheets/${sheetId}/lines/${lineId}/documents`),
    enabled: !!lineId,
  });
}

export function useCreateCommissionSheet() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: CreateCommissionSheetDto) => apiPost<CommissionSheetDto>('/commission-sheets', input), onSuccess: invalidate });
}

export function useDeleteCommissionSheet() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiDelete<void>(`/commission-sheets/${id}`), onSuccess: invalidate });
}

export type CommissionSheetAction =
  | { action: 'recalculate' }
  | { action: 'approve' }
  | { action: 'void'; input: VoidCommissionDto }
  | { action: 'pay'; input: PayCommissionsDto }
  | { action: 'adjustLine'; lineId: string; input: AdjustCommissionLineDto }
  | { action: 'voidPayment'; paymentId: string; input: VoidCommissionDto };

export function useCommissionSheetAction(sheetId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (a: CommissionSheetAction) => {
      const base = `/commission-sheets/${sheetId}`;
      switch (a.action) {
        case 'recalculate':
          return apiPost<CommissionSheetDto>(`${base}/recalculate`);
        case 'approve':
          return apiPost<CommissionSheetDto>(`${base}/approve`);
        case 'void':
          return apiPost<CommissionSheetDto>(`${base}/void`, a.input);
        case 'pay':
          return apiPost<CommissionSheetDto>(`${base}/pay`, a.input);
        case 'adjustLine':
          return apiPatch<CommissionSheetDto>(`${base}/lines/${a.lineId}`, a.input);
        case 'voidPayment':
          return apiPost<CommissionSheetDto>(`${base}/payments/${a.paymentId}/void`, a.input);
      }
    },
    onSuccess: invalidate,
  });
}
