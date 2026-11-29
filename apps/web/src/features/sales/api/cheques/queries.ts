import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChequeCorrectionDto,
  ChequeDateDto,
  ChequeHistoryEventDto,
  ChequeSummaryDto,
  CollectChequeDto,
  IssuedChequeDto,
  ReceivedChequeDto,
  UpdateChequeDetailsDto,
} from '@erp-platform/contracts';

import { apiGet, apiPatch, apiPost } from '../../../../lib/api-client';

export type ReceivedChequeStatus = ReceivedChequeDto['status'];
export type IssuedChequeStatus = IssuedChequeDto['status'];

const RECEIVED_KEY = ['cheques', 'received'];
const ISSUED_KEY = ['cheques', 'issued'];

/** أوراق القبض — customer cheques (?status=&customerId=). */
export function useReceivedCheques(filters: { status?: ReceivedChequeStatus; customerId?: string } = {}, enabled = true) {
  return useQuery({
    queryKey: [...RECEIVED_KEY, filters],
    queryFn: () => {
      const query = new URLSearchParams();
      if (filters.status) query.set('status', filters.status);
      if (filters.customerId) query.set('customerId', filters.customerId);
      const qs = query.toString();
      return apiGet<ReceivedChequeDto[]>(`/cheques/received${qs ? `?${qs}` : ''}`);
    },
    enabled,
  });
}

/** أوراق الدفع — our own cheques given to suppliers (?status=). */
export function useIssuedCheques(filters: { status?: IssuedChequeStatus } = {}, enabled = true) {
  return useQuery({
    queryKey: [...ISSUED_KEY, filters],
    queryFn: () =>
      apiGet<IssuedChequeDto[]>(`/supplier-payments/cheques${filters.status ? `?status=${filters.status}` : ''}`),
    enabled,
  });
}

/** The cheques page cards, per currency (gap #59): in hand / outstanding, due this week, overdue — computed on the server. */
export function useChequeSummary(side: 'received' | 'issued', enabled = true) {
  return useQuery({
    queryKey: [...(side === 'received' ? RECEIVED_KEY : ISSUED_KEY), 'summary'],
    queryFn: () => apiGet<ChequeSummaryDto[]>(side === 'received' ? '/cheques/received/summary' : '/supplier-payments/cheques/summary'),
    enabled,
  });
}

/** Everything a cheque action can change: the cheques lists, the receipt / payment, invoices' paid amounts, statements and treasury balances. */
function useInvalidateAfterChequeAction() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of [
      ['cheques'],
      ['payments-received'],
      ['sales-invoices'],
      ['supplier-payments'],
      ['treasury'],
      ['customers'],
      ['party-statement'],
      ['party-balances'],
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };
}

/** Deposited and paid: the money lands in the chosen bank treasury. */
export function useCollectCheque() {
  const invalidate = useInvalidateAfterChequeAction();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: CollectChequeDto }) =>
      apiPost<void>(`/cheques/received/${id}/collect`, input),
    onSuccess: () => invalidate(),
  });
}

/** Returned unpaid: the receipt stops counting and the customer owes the amount again. */
export function useBounceCheque() {
  const invalidate = useInvalidateAfterChequeAction();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ChequeDateDto }) =>
      apiPost<void>(`/cheques/received/${id}/bounce`, input),
    onSuccess: () => invalidate(),
  });
}

/** Our cheque was paid by the bank (صرف): the bank balance goes down. */
export function useClearIssuedCheque() {
  const invalidate = useInvalidateAfterChequeAction();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ChequeDateDto }) =>
      apiPost<void>(`/supplier-payments/${id}/clear-cheque`, input),
    onSuccess: () => invalidate(),
  });
}

/** Gap #46 (migration 0156): the corrections, one endpoint each — dated, with a reason. */
export type ChequeCorrectionKind = 'undoCollect' | 'represent' | 'bounceIssued' | 'undoClear';
const CORRECTION_PATHS: Record<ChequeCorrectionKind, (id: string) => string> = {
  undoCollect: (id) => `/cheques/received/${id}/undo-collection`,
  represent: (id) => `/cheques/received/${id}/represent`,
  bounceIssued: (id) => `/supplier-payments/${id}/bounce-cheque`,
  undoClear: (id) => `/supplier-payments/${id}/undo-clear-cheque`,
};

export function useChequeCorrection() {
  const invalidate = useInvalidateAfterChequeAction();
  return useMutation({
    mutationFn: ({ kind, id, input }: { kind: ChequeCorrectionKind; id: string; input: ChequeCorrectionDto }) =>
      apiPost<void>(CORRECTION_PATHS[kind](id), input),
    onSuccess: () => invalidate(),
  });
}

/** Number / bank / due date while the cheque is in hand (received) or outstanding (issued). */
export function useUpdateChequeDetails() {
  const invalidate = useInvalidateAfterChequeAction();
  return useMutation({
    mutationFn: ({ side, id, input }: { side: 'received' | 'issued'; id: string; input: UpdateChequeDetailsDto }) =>
      apiPatch<void>(side === 'received' ? `/cheques/received/${id}/details` : `/supplier-payments/${id}/cheque-details`, input),
    onSuccess: () => invalidate(),
  });
}

/** Every step of one cheque, oldest first. */
export function useChequeHistory(side: 'received' | 'issued', id: string | null) {
  return useQuery({
    queryKey: ['cheques', side, 'history', id],
    queryFn: () => apiGet<ChequeHistoryEventDto[]>(side === 'received' ? `/cheques/received/${id}/history` : `/supplier-payments/${id}/cheque-history`),
    enabled: Boolean(id),
  });
}
