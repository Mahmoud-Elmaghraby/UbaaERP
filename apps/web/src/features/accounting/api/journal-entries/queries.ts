import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BulkPostJournalEntriesResultDto,
  CreateJournalEntryDto,
  JournalEntryPageDto,
  JournalEntrySource,
  JournalEntryDto,
  JournalEntryStatus,
  JournalEntryWithLinesDto,
  JournalLinePartyDto,
  JournalLineRulesDto,
  LedgerIntegrityReportDto,
  ReverseJournalEntryDto,
  UpdateJournalEntryDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../../lib/api-client';

export interface JournalEntryFilters {
  status?: JournalEntryStatus;
  fromDate?: string;
  toDate?: string;
}

const LIST_KEY = ['journal-entries'];

function buildQuery(filters: JournalEntryFilters): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.fromDate) params.set('fromDate', filters.fromDate);
  if (filters.toDate) params.set('toDate', filters.toDate);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function useJournalEntries(filters: JournalEntryFilters = {}) {
  return useQuery({
    queryKey: [...LIST_KEY, filters],
    queryFn: () => apiGet<JournalEntryDto[]>(`/journal-entries${buildQuery(filters)}`),
  });
}

/** The journal list's filters — all applied on the server. */
export interface JournalEntryPageFilters extends JournalEntryFilters {
  source?: JournalEntrySource;
  sourceType?: string;
  entryNumber?: string;
  search?: string;
  accountId?: string;
  minAmountMinorUnits?: string;
  maxAmountMinorUnits?: string;
  branchId?: string;
}

function buildPageQuery(filters: JournalEntryPageFilters, limit: number, offset: number): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  return `?${params.toString()}`;
}

/** One server page of journal entries (newest first) with the total count. */
export function useJournalEntriesPage(filters: JournalEntryPageFilters, page: { limit: number; offset: number }) {
  return useQuery({
    queryKey: [...LIST_KEY, 'page', filters, page.limit, page.offset],
    queryFn: () => apiGet<JournalEntryPageDto>(`/journal-entries${buildPageQuery(filters, page.limit, page.offset)}`),
    placeholderData: keepPreviousData,
  });
}

/** ترحيل المحدد — each draft posted on its own; the answer lists what posted and why the rest didn't. */
export function useBulkPostJournalEntries() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => apiPost<BulkPostJournalEntriesResultDto>('/journal-entries/bulk-post', { ids }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LIST_KEY });
      for (const key of [['party-statement'], ['party-balances'], ['customers'], ['suppliers'], ['treasury'], ['ledger-integrity']]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function useJournalEntry(id: string | null | undefined) {
  return useQuery({
    queryKey: ['journal-entries', id],
    queryFn: () => apiGet<JournalEntryWithLinesDto>(`/journal-entries/${id}`),
    enabled: Boolean(id),
  });
}

export function useCreateJournalEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateJournalEntryDto) =>
      apiPost<JournalEntryWithLinesDto>('/journal-entries', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: LIST_KEY }),
  });
}

export function useUpdateJournalEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateJournalEntryDto }) =>
      apiPatch<JournalEntryWithLinesDto>(`/journal-entries/${id}`, input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['journal-entries', data.id] });
    },
  });
}

export function usePostJournalEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost<JournalEntryWithLinesDto>(`/journal-entries/${id}/post`),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['journal-entries', data.id] });
      // A line naming a party or treasury moves its statement / balance (migration 0132).
      for (const key of [['party-statement'], ['party-balances'], ['customers'], ['suppliers'], ['treasury'], ['ledger-integrity']]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function useCancelJournalEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost<JournalEntryDto>(`/journal-entries/${id}/cancel`),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['journal-entries', data.id] });
    },
  });
}

/** reverse() creates a brand-new draft entry with every line's debit/credit swapped
 * (JournalEntriesService.reverse()) — not a status change on the original entry, so
 * this also invalidates the whole list (a new row appears), not just the source
 * entry's own detail query. */
export function useReverseJournalEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ReverseJournalEntryDto }) =>
      apiPost<JournalEntryWithLinesDto>(`/journal-entries/${id}/reverse`, input),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: LIST_KEY });
      queryClient.invalidateQueries({ queryKey: ['journal-entries', variables.id] });
    },
  });
}

/** Only a draft entry can be deleted (JournalEntriesService.delete() — a posted entry
 * is a ledger-worthy fact, reversed rather than deleted, same rationale as Purchase
 * Invoices' post()). */
export function useDeleteJournalEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/journal-entries/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: LIST_KEY }),
  });
}

/** What a manual line on each special account must carry (customer / supplier / employee / treasury / locked). */
export function useJournalLineRules() {
  return useQuery({
    queryKey: ['journal-entries', 'line-rules'],
    queryFn: () => apiGet<JournalLineRulesDto>('/journal-entries/line-rules'),
    staleTime: 60_000,
  });
}

/** The parties a manual line can name — served by Accounting, so no Sales / Purchases / HR permission is needed. */
export function useJournalLineParties(kind: 'customer' | 'supplier' | 'employee', enabled: boolean) {
  return useQuery({
    queryKey: ['journal-entries', 'parties', kind],
    queryFn: () => apiGet<JournalLinePartyDto[]>(`/journal-entries/parties?kind=${kind}`),
    enabled,
    staleTime: 60_000,
  });
}

/** فحص سلامة البيانات — every control account against its sub-ledger. */
export function useLedgerIntegrity() {
  return useQuery({
    queryKey: ['ledger-integrity'],
    queryFn: () => apiGet<LedgerIntegrityReportDto>('/ledger-integrity'),
  });
}
