import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CustomerGroupDto, SaveCustomerGroupDto } from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPost, apiPut } from '../../../../lib/api-client';

/** Customer groups (migration 0135). */
export function useCustomerGroups() {
  return useQuery({
    queryKey: ['customer-groups'],
    queryFn: () => apiGet<CustomerGroupDto[]>('/customer-groups'),
    staleTime: 60_000,
  });
}

export function useSaveCustomerGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: SaveCustomerGroupDto }) =>
      id ? apiPut<CustomerGroupDto>(`/customer-groups/${id}`, input) : apiPost<CustomerGroupDto>('/customer-groups', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customer-groups'] }),
  });
}

export function useDeleteCustomerGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/customer-groups/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customer-groups'] }),
  });
}
