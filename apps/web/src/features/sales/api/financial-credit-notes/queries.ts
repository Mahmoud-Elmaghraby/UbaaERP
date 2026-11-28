import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AllocateFinancialCreditNoteDto,
  CreateFinancialCreditNoteDto,
  FinancialCreditNoteDto,
  FinancialCreditNoteRowDto,
  VoidPaymentDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPost } from '../../../../lib/api-client';

const KEY = ['financial-credit-notes'];

export function useFinancialCreditNotes(filters: { customerId?: string; salesInvoiceId?: string } = {}) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => Boolean(v)) as [string, string][]).toString();
  return useQuery({
    queryKey: [...KEY, 'list', filters],
    queryFn: () => apiGet<FinancialCreditNoteRowDto[]>(`/financial-credit-notes${query ? `?${query}` : ''}`),
  });
}

export function useFinancialCreditNote(id: string | null | undefined) {
  return useQuery({
    queryKey: [...KEY, id],
    queryFn: () => apiGet<FinancialCreditNoteDto>(`/financial-credit-notes/${id}`),
    enabled: Boolean(id),
  });
}

/** Everything a note changes: its own views, invoice balances, statements. */
function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: KEY });
    queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
    queryClient.invalidateQueries({ queryKey: ['payments-received'] });
    // The merged credit notes list (gap #59).
    queryClient.invalidateQueries({ queryKey: ['sales-credit-notes', 'register'] });
  };
}

export function useCreateFinancialCreditNote() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: CreateFinancialCreditNoteDto) => apiPost<FinancialCreditNoteDto>('/financial-credit-notes', input),
    onSuccess: invalidate,
  });
}

export function useFinancialCreditNoteAction() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'post' | 'cancel' }) =>
      apiPost<FinancialCreditNoteDto>(`/financial-credit-notes/${id}/${action}`),
    onSuccess: invalidate,
  });
}

export function useAllocateFinancialCreditNote() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: AllocateFinancialCreditNoteDto }) =>
      apiPost<FinancialCreditNoteDto>(`/financial-credit-notes/${id}/allocate`, input),
    onSuccess: invalidate,
  });
}

export function useVoidFinancialCreditNote() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: VoidPaymentDto }) =>
      apiPost<FinancialCreditNoteDto>(`/financial-credit-notes/${id}/void`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteFinancialCreditNote() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiDelete<void>(`/financial-credit-notes/${id}`), onSuccess: invalidate });
}
