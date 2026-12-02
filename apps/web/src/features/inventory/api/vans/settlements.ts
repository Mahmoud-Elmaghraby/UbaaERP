import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ApproveVanSettlementDto,
  CreateVanSettlementDto,
  UpdateVanSettlementCountDto,
  VanSettlementDto,
  VanSettlementReviewDto,
  VoidVanSettlementDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../../lib/api-client';
import { invalidateStockViews } from '../stock-documents/queries';

/** Migration 0159: the rep's settlement (/van-settlements); the list is server-paged (gap #59) under this key. */
export const VAN_SETTLEMENTS_KEY = ['van-settlements'] as const;
const KEY = VAN_SETTLEMENTS_KEY;

function useInvalidate() {
  const queryClient = useQueryClient();
  return (data?: VanSettlementDto) => {
    if (data) queryClient.setQueryData([...KEY, 'detail', data.id], data);
    invalidateStockViews(queryClient);
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: KEY }),
      queryClient.invalidateQueries({ queryKey: ['van-loads'] }),
      queryClient.invalidateQueries({ queryKey: ['stock-transfers'] }),
      queryClient.invalidateQueries({ queryKey: ['treasury'] }),
      queryClient.invalidateQueries({ queryKey: ['hr'] }),
    ]);
  };
}

export function useVanSettlement(id: string | undefined) {
  return useQuery({
    queryKey: [...KEY, 'detail', id ?? ''],
    queryFn: () => apiGet<VanSettlementDto>(`/van-settlements/${id}`),
    enabled: Boolean(id),
  });
}

export function useVanSettlementReview(id: string | undefined) {
  return useQuery({
    queryKey: [...KEY, 'review', id ?? ''],
    queryFn: () => apiGet<VanSettlementReviewDto>(`/van-settlements/${id}/review`),
    enabled: Boolean(id),
  });
}

export function useCreateVanSettlement() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: CreateVanSettlementDto) => apiPost<VanSettlementDto>('/van-settlements', input),
    onSuccess: (data) => invalidate(data),
  });
}

export type VanSettlementAction =
  | { action: 'count'; input: UpdateVanSettlementCountDto }
  | { action: 'refresh' }
  | { action: 'approve'; input: ApproveVanSettlementDto }
  | { action: 'void'; input: VoidVanSettlementDto };

export function useVanSettlementAction(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (a: VanSettlementAction) => {
      switch (a.action) {
        case 'count':
          return apiPatch<VanSettlementDto>(`/van-settlements/${id}`, a.input);
        case 'refresh':
          return apiPost<VanSettlementDto>(`/van-settlements/${id}/refresh`, {});
        case 'approve':
          return apiPost<VanSettlementDto>(`/van-settlements/${id}/approve`, a.input);
        case 'void':
          return apiPost<VanSettlementDto>(`/van-settlements/${id}/void`, a.input);
      }
    },
    onSuccess: (data) => invalidate(data),
  });
}

export function useDeleteVanSettlement() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiDelete<void>(`/van-settlements/${id}`), onSuccess: () => invalidate() });
}
