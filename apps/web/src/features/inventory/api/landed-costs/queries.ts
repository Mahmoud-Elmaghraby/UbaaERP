import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApplyLandedCostDto, LandedCostDto, LandedCostSourceLineDto, VoidLandedCostDto } from '@erp-platform/contracts';

import { apiGet, apiPost } from '../../../../lib/api-client';

/** The landed costs list is server-paged (gap #59) under this key; applying one invalidates it. */
export const LANDED_COSTS_KEY = ['landed-costs'] as const;

export function useLandedCost(id: string | undefined) {
  return useQuery({
    queryKey: ['landed-costs', id],
    queryFn: () => apiGet<LandedCostDto>(`/landed-costs/${id}`),
    enabled: Boolean(id),
  });
}

export function useApplyLandedCost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ApplyLandedCostDto) => apiPost<LandedCostDto>('/landed-costs', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['landed-costs'] });
      queryClient.invalidateQueries({ queryKey: ['stock-levels'] });
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
    },
  });
}

/** Void a landed cost (migration 0169): its value comes back off stock / cost of goods sold. */
export function useVoidLandedCost(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: VoidLandedCostDto) => apiPost<LandedCostDto>(`/landed-costs/${id}/void`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['landed-costs'] });
      queryClient.invalidateQueries({ queryKey: ['stock-levels'] });
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
    },
  });
}

/** Posted bills' service lines a landed cost can come from, with what is left of each (migration 0169). */
export function useLandedCostSourceLines(purchaseInvoiceId?: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['landed-costs', 'source-lines', purchaseInvoiceId ?? null],
    queryFn: () =>
      apiGet<LandedCostSourceLineDto[]>(
        `/landed-costs/source-lines${purchaseInvoiceId ? `?purchaseInvoiceId=${purchaseInvoiceId}` : ''}`,
      ),
  });
}

/** Whether unlinked costs have their own clearing account (else they credit purchase expense). */
export function useLandedCostSetup() {
  return useQuery({
    queryKey: ['landed-costs', 'setup'],
    queryFn: () => apiGet<{ clearingAccountConfigured: boolean }>('/landed-costs/setup'),
    staleTime: 60_000,
  });
}
