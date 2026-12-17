import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateSalesOrderDto,
  CreditOverrideDto,
  SalesOrderDto,
  SalesOrderListItemDto,
  SalesOrderWithLinesDto,
  UpdateSalesOrderDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../../lib/api-client';

const LIST_KEY = ['sales-orders'];

/** Each row carries its server-computed total (after both discount levels). */
export function useSalesOrders(enabled = true) {
  return useQuery({ queryKey: LIST_KEY, queryFn: () => apiGet<SalesOrderListItemDto[]>('/sales-orders'), enabled });
}

export function useSalesOrder(id: string | null | undefined) {
  return useQuery({
    queryKey: ['sales-orders', id],
    queryFn: () => apiGet<SalesOrderWithLinesDto>(`/sales-orders/${id}`),
    enabled: Boolean(id),
  });
}

export function useCreateSalesOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSalesOrderDto) => apiPost<SalesOrderWithLinesDto>('/sales-orders', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      // Creating a sales order from a quotation doesn't change the quotation's own
      // status, but it does change whether it's still "eligible" for another sales
      // order (the quotation page offers "convert" only while none exists).
      queryClient.invalidateQueries({ queryKey: ['quotations'] });
    },
  });
}

export function useUpdateSalesOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateSalesOrderDto }) =>
      apiPatch<SalesOrderWithLinesDto>(`/sales-orders/${id}`, input),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['sales-orders', variables.id] });
    },
  });
}

function useStatusTransition(action: 'confirm' | 'cancel') {
  const queryClient = useQueryClient();
  return useMutation({
    // A confirm may carry the credit override reason (W1).
    mutationFn: (input: string | { id: string; body: CreditOverrideDto }) =>
      typeof input === 'string'
        ? apiPost<SalesOrderDto>(`/sales-orders/${input}/${action}`)
        : apiPost<SalesOrderDto>(`/sales-orders/${input.id}/${action}`, input.body),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['sales-orders', data.id] });
    },
  });
}

export function useConfirmSalesOrder() {
  return useStatusTransition('confirm');
}

export function useCancelSalesOrder() {
  return useStatusTransition('cancel');
}

/** Gap #90: close what is left undelivered of the order. */
export function useCloseSalesOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => apiPost<SalesOrderDto>(`/sales-orders/${id}/close`, { reason }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['sales-orders', data.id] });
      queryClient.invalidateQueries({ queryKey: ['stock'] });
    },
  });
}

export function useDeleteSalesOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/sales-orders/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: LIST_KEY }),
  });
}
