import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateDeliveryDto, DeliveryDto, DeliveryWithLinesDto, DocumentPageDto } from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPost } from '../../../../lib/api-client';

const LIST_KEY = ['deliveries'];

/** Rows a delivery picker loads per search. */
const PICKER_SIZE = 30;

/**
 * A delivery picker's rows from the server (gap #59): the newest `status` deliveries matching what is typed (number,
 * order number or customer, Arabic-folded by the API), plus the chosen one when it isn't among them — never the whole
 * list (14k+ deliveries after two months at Alomda).
 */
export function useDeliveryPickerSearch(query: string, status: DeliveryDto['status'], selectedId: string | null | undefined) {
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  const results = useQuery({
    queryKey: [...LIST_KEY, 'picker', status, debounced],
    queryFn: () => {
      const params = new URLSearchParams({ limit: String(PICKER_SIZE), offset: '0', status });
      if (debounced) params.set('q', debounced);
      return apiGet<DocumentPageDto<DeliveryDto>>(`/deliveries?${params.toString()}`);
    },
    placeholderData: keepPreviousData,
  });
  const rows = results.data?.items ?? [];
  const missing = Boolean(selectedId && results.data && !rows.some((d) => d.id === selectedId));
  const selected = useDelivery(missing ? selectedId : null);
  return {
    deliveries: missing && selected.data ? [selected.data as DeliveryDto, ...rows] : rows,
    /** Nothing of this status at all (no search typed). */
    none: Boolean(results.data && !debounced && results.data.total === 0),
  };
}

/** Scoped list (?salesOrderId=) — used by the create form's delivering worksheet to find
 * what's already been delivered against a given sales order (see
 * hooks/deliveries/use-sales-order-remaining.ts). */
export function useDeliveriesBySalesOrder(salesOrderId: string | null | undefined) {
  return useQuery({
    queryKey: ['deliveries', 'by-so', salesOrderId],
    queryFn: () => apiGet<DeliveryDto[]>(`/deliveries?salesOrderId=${salesOrderId}`),
    enabled: Boolean(salesOrderId),
  });
}

export function useDelivery(id: string | null | undefined) {
  return useQuery({
    queryKey: ['deliveries', id],
    queryFn: () => apiGet<DeliveryWithLinesDto>(`/deliveries/${id}`),
    enabled: Boolean(id),
  });
}

export function useCreateDelivery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateDeliveryDto) => apiPost<DeliveryWithLinesDto>('/deliveries', input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['deliveries', 'by-so', data.salesOrderId] });
    },
  });
}

/** No useUpdateDelivery — same as Goods Receipts, the backend has no update() at all
 * (a wrong draft is cancelled/deleted and recreated instead). */

function useStatusTransition(action: 'confirm' | 'cancel') {
  const queryClient = useQueryClient();
  return useMutation({
    // confirm() actually returns a DeliveryWithLinesDto and cancel() a plain
    // DeliveryDto (per the controller) — typed here as the narrower DeliveryDto, which
    // both responses satisfy structurally, since only id/salesOrderId/status are read
    // from the result.
    mutationFn: (id: string) => apiPost<DeliveryDto>(`/deliveries/${id}/${action}`),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['deliveries', data.id] });
      queryClient.invalidateQueries({ queryKey: ['deliveries', 'by-so', data.salesOrderId] });
      // Confirming a delivery recomputes the parent sales order's status
      // (partially_delivered/fully_delivered) server-side in the same transaction.
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    },
  });
}

export function useConfirmDelivery() {
  return useStatusTransition('confirm');
}

export function useCancelDelivery() {
  return useStatusTransition('cancel');
}

export function useDeleteDelivery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/deliveries/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: LIST_KEY }),
  });
}
