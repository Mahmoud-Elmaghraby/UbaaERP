import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateVanLoadDto,
  ReceiveStockTransferDto,
  RepVanDto,
  StockLevelDto,
  StockTransferDto,
  StockTransferWithLinesDto,
  UpdateVanLoadDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../../lib/api-client';
import { invalidateStockViews } from '../stock-documents/queries';

/** Migration 0158: the rep's van and its load requests (/van-loads). */
const VAN_LOADS = ['van-loads'] as const;

export function useMyVan(enabled = true) {
  return useQuery({
    queryKey: [...VAN_LOADS, 'my-van'],
    queryFn: () => apiGet<RepVanDto | null>('/van-loads/my-van'),
    enabled,
  });
}

export function useMyVanStock(enabled: boolean) {
  return useQuery({
    queryKey: [...VAN_LOADS, 'my-van', 'stock'],
    queryFn: () => apiGet<StockLevelDto[]>('/van-loads/my-van/stock'),
    enabled,
  });
}

export function useVanLoads(enabled = true) {
  return useQuery({
    queryKey: [...VAN_LOADS, 'list'],
    queryFn: () => apiGet<StockTransferDto[]>('/van-loads'),
    enabled,
  });
}

export function useVanLoad(id: string | undefined) {
  return useQuery({
    queryKey: [...VAN_LOADS, 'detail', id ?? ''],
    queryFn: () => apiGet<StockTransferWithLinesDto>(`/van-loads/${id}`),
    enabled: Boolean(id),
  });
}

function useVanLoadMutation<TInput>(request: (input: TInput) => Promise<StockTransferWithLinesDto>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (data) => {
      queryClient.setQueryData([...VAN_LOADS, 'detail', data.id], data);
      void queryClient.invalidateQueries({ queryKey: VAN_LOADS });
      void queryClient.invalidateQueries({ queryKey: ['stock-transfers'] });
      invalidateStockViews(queryClient);
    },
  });
}

export function useCreateVanLoad() {
  return useVanLoadMutation((input: CreateVanLoadDto) => apiPost<StockTransferWithLinesDto>('/van-loads', input));
}

export function useUpdateVanLoad(id: string) {
  return useVanLoadMutation((input: UpdateVanLoadDto) => apiPatch<StockTransferWithLinesDto>(`/van-loads/${id}`, input));
}

export function useReceiveVanLoad(id: string) {
  return useVanLoadMutation((input: ReceiveStockTransferDto) =>
    apiPost<StockTransferWithLinesDto>(`/van-loads/${id}/receive`, input),
  );
}

export function useDeleteVanLoad() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/van-loads/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: VAN_LOADS }),
  });
}
