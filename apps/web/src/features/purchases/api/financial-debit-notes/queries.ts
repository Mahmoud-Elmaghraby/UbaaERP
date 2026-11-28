import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AllocateFinancialDebitNoteDto,
  CreateFinancialDebitNoteDto,
  FinancialDebitNoteDto,
  FinancialDebitNoteRowDto,
  VoidPaymentDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPost } from '../../../../lib/api-client';
import { useSupplierOutstandingInvoices } from '../supplier-payments/queries';

const KEY = ['financial-debit-notes'];

export function useFinancialDebitNotes(filters: { supplierId?: string; purchaseInvoiceId?: string } = {}) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => Boolean(v)) as [string, string][]).toString();
  return useQuery({
    queryKey: [...KEY, 'list', filters],
    queryFn: () => apiGet<FinancialDebitNoteRowDto[]>(`/financial-debit-notes${query ? `?${query}` : ''}`),
  });
}

export function useFinancialDebitNote(id: string | null | undefined) {
  return useQuery({
    queryKey: [...KEY, id],
    queryFn: () => apiGet<FinancialDebitNoteDto>(`/financial-debit-notes/${id}`),
    enabled: Boolean(id),
  });
}

/** Everything a note changes: its own views, invoice balances, statements. */
function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: KEY });
    queryClient.invalidateQueries({ queryKey: ['purchase-invoices'] });
    queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
    // The merged debit notes list (gap #59).
    queryClient.invalidateQueries({ queryKey: ['purchase-debit-notes', 'register'] });
  };
}

export function useCreateFinancialDebitNote() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: CreateFinancialDebitNoteDto) => apiPost<FinancialDebitNoteDto>('/financial-debit-notes', input),
    onSuccess: invalidate,
  });
}

export function useFinancialDebitNoteAction() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'post' | 'cancel' }) =>
      apiPost<FinancialDebitNoteDto>(`/financial-debit-notes/${id}/${action}`),
    onSuccess: invalidate,
  });
}

export function useAllocateFinancialDebitNote() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: AllocateFinancialDebitNoteDto }) =>
      apiPost<FinancialDebitNoteDto>(`/financial-debit-notes/${id}/allocate`, input),
    onSuccess: invalidate,
  });
}

export function useVoidFinancialDebitNote() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: VoidPaymentDto }) =>
      apiPost<FinancialDebitNoteDto>(`/financial-debit-notes/${id}/void`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteFinancialDebitNote() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiDelete<void>(`/financial-debit-notes/${id}`), onSuccess: invalidate });
}

/** The supplier's posted invoices with something still owed, shaped for the note screens. */
export function useSupplierOpenInvoices(supplierId: string | null | undefined, enabled = true) {
  const { data, ...rest } = useSupplierOutstandingInvoices(enabled ? supplierId : null);
  const rows = (data ?? [])
    .filter((row) => BigInt(row.outstandingAmount.amountMinorUnits) > 0n)
    .map((row) => ({
      id: row.purchaseInvoiceId,
      invoiceNumber: row.invoiceNumber,
      status: 'posted' as const,
      currency: row.outstandingAmount.currency,
      outstandingMinorUnits: row.outstandingAmount.amountMinorUnits,
    }));
  return { ...rest, data: rows };
}
