import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateCustomerDto,
  CustomerAccountSummaryDto,
  CustomerCreditCheckDto,
  CustomerDto,
  UpdateCustomerDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../../lib/api-client';

export function useCustomers() {
  return useQuery({ queryKey: ['customers'], queryFn: () => apiGet<CustomerDto[]>('/customers') });
}

export function useCustomer(id: string | null | undefined) {
  return useQuery({
    queryKey: ['customers', id],
    queryFn: () => apiGet<CustomerDto>(`/customers/${id}`),
    enabled: Boolean(id),
  });
}

/** The walk-in customer (null when none, or not the rep's) — a form's default without loading every customer (gap #59). */
export function useWalkInCustomer(enabled = true) {
  return useQuery({ queryKey: ['customers', 'walk-in'], queryFn: () => apiGet<CustomerDto | null>('/customers/walk-in'), enabled });
}

/** Whether there is at least one active customer (the one-row page's total), for "add a customer first" states. */
export function useHasCustomers(enabled = true) {
  return useQuery({
    queryKey: ['customers', 'any'],
    queryFn: () => apiGet<{ total: number }>('/customers?limit=1&offset=0&status=active'),
    select: (page) => page.total > 0,
    enabled,
  });
}

export function useCreateCustomer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateCustomerDto) => apiPost<CustomerDto>('/customers', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customers'] }),
  });
}

export function useUpdateCustomer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateCustomerDto }) =>
      apiPatch<CustomerDto>(`/customers/${id}`, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customers'] }),
  });
}

export function useDeleteCustomer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/customers/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customers'] }),
  });
}

/** Balance, overdue, aging — the customer page header. */
export function useCustomerAccountSummary(customerId: string | undefined) {
  return useQuery({
    queryKey: ['customers', customerId, 'account-summary'],
    queryFn: () => apiGet<CustomerAccountSummaryDto>(`/customers/${customerId}/account-summary`),
    enabled: Boolean(customerId),
  });
}

/**
 * Credit limit status for a new document of `amountMinorUnits` (migration 0109) —
 * the same rule the confirm / post endpoints enforce. Disabled without a customer.
 */
export function useCustomerCreditCheck(
  customerId: string | null | undefined,
  amountMinorUnits: string | null | undefined,
  currency?: string | null,
) {
  const amount = amountMinorUnits && /^\d+$/.test(amountMinorUnits) ? amountMinorUnits : '0';
  const params = new URLSearchParams({ amountMinorUnits: amount });
  if (currency) params.set('currency', currency);
  return useQuery({
    queryKey: ['customers', customerId, 'credit-check', amount, currency ?? null],
    queryFn: () => apiGet<CustomerCreditCheckDto>(`/customers/${customerId}/credit-check?${params.toString()}`),
    enabled: Boolean(customerId),
  });
}
