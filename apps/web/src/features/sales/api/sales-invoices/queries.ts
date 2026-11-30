import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateSalesInvoiceDto, SalesInvoiceDto, SalesInvoiceRegisterPageDto, SalesInvoiceRegisterRowDto, SalesInvoiceWithLinesDto, PostSalesInvoiceDto } from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPost } from '../../../../lib/api-client';

const LIST_KEY = ['sales-invoices'];

export function useSalesInvoices() {
  return useQuery({ queryKey: LIST_KEY, queryFn: () => apiGet<SalesInvoiceDto[]>('/sales-invoices') });
}

export function useSalesInvoicesBySalesOrder(salesOrderId: string | null | undefined) {
  return useQuery({
    queryKey: ['sales-invoices', 'by-so', salesOrderId],
    queryFn: () => apiGet<SalesInvoiceDto[]>(`/sales-invoices?salesOrderId=${salesOrderId}`),
    enabled: Boolean(salesOrderId),
  });
}

export function useSalesInvoice(id: string | null | undefined) {
  return useQuery({
    queryKey: ['sales-invoices', id],
    queryFn: () => apiGet<SalesInvoiceWithLinesDto>(`/sales-invoices/${id}`),
    enabled: Boolean(id),
  });
}

export function useCreateSalesInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSalesInvoiceDto) => apiPost<SalesInvoiceWithLinesDto>('/sales-invoices', input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['sales-invoices', 'by-so', data.salesOrderId] });
    },
  });
}

/** No useUpdateSalesInvoice — same as Purchase Invoices, the backend has no update() at
 * all (a wrong draft is cancelled/deleted and recreated instead). */

/** Posting is the one action in this whole entity whose integration event goes through
 * the Outbox rather than the plain Event Bus (see SalesInvoicesService.post()'s own doc
 * comment) — but that's a backend-only distinction; from here it's just another
 * one-way POST /:id/post, same shape as every other status transition. */
function useStatusTransition(action: 'post' | 'cancel') {
  const queryClient = useQueryClient();
  return useMutation({
    // A post may carry «collect now» (migration 0158): the receipt made in the same step.
    // post() actually returns a SalesInvoiceWithLinesDto and cancel() a plain
    // SalesInvoiceDto (per the controller) — typed here as the narrower
    // SalesInvoiceDto, which both responses satisfy structurally, since only
    // id/salesOrderId/status are read from the result.
    mutationFn: (input: string | { id: string; body: PostSalesInvoiceDto }) =>
      typeof input === 'string'
        ? apiPost<SalesInvoiceDto>(`/sales-invoices/${input}/${action}`)
        : apiPost<SalesInvoiceDto>(`/sales-invoices/${input.id}/${action}`, input.body),
    onSuccess: (data) => {
      // A collected invoice also changed the receipts and the customer's balance.
      queryClient.invalidateQueries({ queryKey: ['payments-received'] });
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['sales-invoices', data.id] });
      queryClient.invalidateQueries({ queryKey: ['sales-invoices', 'by-so', data.salesOrderId] });
    },
  });
}

export function usePostSalesInvoice() {
  return useStatusTransition('post');
}

export function useCancelSalesInvoice() {
  return useStatusTransition('cancel');
}

export function useDeleteSalesInvoice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/sales-invoices/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: LIST_KEY }),
  });
}

export interface InvoiceRegisterFilters {
  customerId?: string;
  status?: string;
  openOnly?: boolean;
  fromDate?: string;
  toDate?: string;
  salesRepId?: string;
}

/** Invoices with customer and paid / credited / outstanding / overdue — lists, allocation, customer page. */
export function useSalesInvoiceRegister(filters: InvoiceRegisterFilters = {}, enabled = true) {
  return useQuery({
    queryKey: ['sales-invoices', 'register', filters],
    queryFn: () => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') query.set(key, String(value));
      const qs = query.toString();
      return apiGet<SalesInvoiceRegisterRowDto[]>(`/sales-invoices/register${qs ? `?${qs}` : ''}`);
    },
    enabled,
  });
}

/** The invoices list's filters (server-side, gap #83). */
export interface InvoiceRegisterPageFilters {
  status?: string;
  openOnly?: boolean;
  fromDate?: string;
  toDate?: string;
  salesRepId?: string;
  withoutRep?: boolean;
  branchId?: string;
  customerId?: string;
  q?: string;
  sort?: 'newest' | 'oldest' | 'total_desc' | 'outstanding_desc';
}

function registerPagePath(filters: InvoiceRegisterPageFilters, limit: number, offset: number): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '' && value !== false) query.set(key, String(value));
  }
  query.set('limit', String(limit));
  query.set('offset', String(offset));
  return `/sales-invoices/register?${query.toString()}`;
}

/** One page of the register with the whole result's count, totals and status counts. */
export function useSalesInvoiceRegisterPage(filters: InvoiceRegisterPageFilters, page: { limit: number; offset: number }, enabled = true) {
  return useQuery({
    queryKey: ['sales-invoices', 'register-page', filters, page],
    queryFn: () => apiGet<SalesInvoiceRegisterPageDto>(registerPagePath(filters, page.limit, page.offset)),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** One page, outside React Query (the Excel export walks every page). */
export function fetchSalesInvoiceRegisterPage(filters: InvoiceRegisterPageFilters, limit: number, offset: number): Promise<SalesInvoiceRegisterPageDto> {
  return apiGet<SalesInvoiceRegisterPageDto>(registerPagePath(filters, limit, offset));
}
