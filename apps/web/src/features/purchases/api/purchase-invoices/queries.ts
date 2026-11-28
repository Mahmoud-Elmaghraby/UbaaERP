import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  VoidPaymentDto, CreatePurchaseInvoiceDto, UpdatePurchaseInvoiceDto, PurchaseInvoiceDto, PurchaseInvoiceRegisterPageDto, PurchaseInvoiceWithLinesDto } from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../../lib/api-client';

const LIST_KEY = ['purchase-invoices'];

/** Unscoped list — like Goods Receipts and Purchase Returns, GET /purchase-invoices has
 * no required filter, so Purchase Invoices gets its own routed page with a plain master
 * list. */
export function usePurchaseInvoices() {
  return useQuery({ queryKey: LIST_KEY, queryFn: () => apiGet<PurchaseInvoiceDto[]>('/purchase-invoices') });
}

/** Scoped list (?purchaseOrderId=) — used by the create form's invoicing worksheet to
 * find what's already been invoiced against a given PO (see
 * hooks/purchase-invoices/use-purchase-order-invoiceable.ts). */
export function usePurchaseInvoicesByPurchaseOrder(purchaseOrderId: string | null | undefined) {
  return useQuery({
    queryKey: ['purchase-invoices', 'by-po', purchaseOrderId],
    queryFn: () => apiGet<PurchaseInvoiceDto[]>(`/purchase-invoices?purchaseOrderId=${purchaseOrderId}`),
    enabled: Boolean(purchaseOrderId),
  });
}

export function usePurchaseInvoice(id: string | null | undefined) {
  return useQuery({
    queryKey: ['purchase-invoices', id],
    queryFn: () => apiGet<PurchaseInvoiceWithLinesDto>(`/purchase-invoices/${id}`),
    enabled: Boolean(id),
  });
}

export function useCreatePurchaseInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreatePurchaseInvoiceDto) =>
      apiPost<PurchaseInvoiceWithLinesDto>('/purchase-invoices', input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['purchase-invoices', 'by-po', data.purchaseOrderId] });
    },
  });
}

/** Edits a draft, sent whole as on create (gap #73): PATCH /purchase-invoices/:id. */
export function useUpdatePurchaseInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdatePurchaseInvoiceDto }) =>
      apiPatch<PurchaseInvoiceWithLinesDto>(`/purchase-invoices/${id}`, input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['purchase-invoices', data.id] });
      queryClient.invalidateQueries({ queryKey: ['purchase-invoices', 'by-po', data.purchaseOrderId] });
    },
  });
}

/** Posting (not "confirming" — matches the backend's own /:id/post route and accounting
 * terminology: a posted invoice is a ledger-worthy fact) is the one action in this whole
 * module whose integration event goes through the Outbox rather than the plain Event Bus
 * (see PurchaseInvoicesService.post()'s own doc comment) — but that's a backend-only
 * distinction; from here it's just another one-way POST /:id/post, same shape as every
 * other status transition in this module. */
function useStatusTransition(action: 'post' | 'cancel') {
  const queryClient = useQueryClient();
  return useMutation({
    // post() actually returns a PurchaseInvoiceWithLinesDto and cancel() a plain
    // PurchaseInvoiceDto (per the controller) — typed here as the narrower
    // PurchaseInvoiceDto, which both responses satisfy structurally, since only
    // id/purchaseOrderId/status are read from the result.
    mutationFn: (id: string) => apiPost<PurchaseInvoiceDto>(`/purchase-invoices/${id}/${action}`),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['purchase-invoices', data.id] });
      queryClient.invalidateQueries({ queryKey: ['purchase-invoices', 'by-po', data.purchaseOrderId] });
    },
  });
}

export function usePostPurchaseInvoice() {
  return useStatusTransition('post');
}

export function useCancelPurchaseInvoice() {
  return useStatusTransition('cancel');
}

/** Cancels a posted invoice by a full return + debit note (#69, migration 0144). */
export function useVoidPurchaseInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: VoidPaymentDto }) =>
      apiPost<PurchaseInvoiceDto>(`/purchase-invoices/${id}/void`, input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['purchase-invoices', data.id] });
      queryClient.invalidateQueries({ queryKey: ['purchase-returns'] });
      queryClient.invalidateQueries({ queryKey: ['purchase-debit-notes'] });
      queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
    },
  });
}

export function useDeletePurchaseInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/purchase-invoices/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: LIST_KEY }),
  });
}

/** The purchase-invoices list's filters (server-side, gap #83). */
export interface PurchaseInvoiceRegisterPageFilters {
  status?: string;
  openOnly?: boolean;
  fromDate?: string;
  toDate?: string;
  branchId?: string;
  supplierId?: string;
  q?: string;
  sort?: 'newest' | 'oldest' | 'total_desc' | 'outstanding_desc';
}

function registerPagePath(filters: PurchaseInvoiceRegisterPageFilters, limit: number, offset: number): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '' && value !== false) query.set(key, String(value));
  }
  query.set('limit', String(limit));
  query.set('offset', String(offset));
  return `/purchase-invoices/register?${query.toString()}`;
}

/** One page of the register with the whole result's count, totals and status counts. */
export function usePurchaseInvoiceRegisterPage(filters: PurchaseInvoiceRegisterPageFilters, page: { limit: number; offset: number }, enabled = true) {
  return useQuery({
    queryKey: ['purchase-invoices', 'register-page', filters, page],
    queryFn: () => apiGet<PurchaseInvoiceRegisterPageDto>(registerPagePath(filters, page.limit, page.offset)),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** One page, outside React Query (the Excel export walks every page). */
export function fetchPurchaseInvoiceRegisterPage(filters: PurchaseInvoiceRegisterPageFilters, limit: number, offset: number): Promise<PurchaseInvoiceRegisterPageDto> {
  return apiGet<PurchaseInvoiceRegisterPageDto>(registerPagePath(filters, limit, offset));
}
