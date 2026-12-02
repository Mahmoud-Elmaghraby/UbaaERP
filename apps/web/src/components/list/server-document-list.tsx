import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import type { DocumentPageDto } from '@erp-platform/contracts';
import { Button, DataTable, EmptyState, PageHeader, toast, useHasPermission } from '@erp-platform/ui';
import { X } from 'lucide-react';

import { apiGet } from '../../lib/api-client';
import { downloadXlsx, type Cell } from '../../lib/xlsx';
import { BranchFilter, useBranchColumn } from './branch-column';
import { StatusTabs } from './status-tabs';
import { PartyPicker } from '../party/party-picker';
import { PURCH, SALES } from '../../lib/permissions';
import { DateRangeFilter, EXPORT_MAX_ROWS, ExportButton, ListTotals, fetchAllPages, serverPaging, useServerListParams } from './server-list';

/**
 * A server-paged document list (gaps #59 / #83, phase 3): every document newest first, 50 a page, status tabs with
 * counts for the whole result, date / branch / party filters and the search sent to the API, totals of the whole
 * result (when the document has an amount) and an Excel export of the filtered result. The page, size, search and
 * filters live in the URL. Each list page only declares its columns, tabs and export.
 */

export type ListQuery = Record<string, string | number | boolean | undefined | null>;

/** `/path?…&limit=&offset=` from the non-empty query values. */
export function pagedPath(path: string, query: ListQuery, limit: number, offset: number): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) params.set(key, String(value));
  }
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  return `${path}?${params.toString()}`;
}

/** One page of a document list, outside React Query (the export walks every page). */
export function fetchDocumentPage<T>(path: string, query: ListQuery, limit: number, offset: number): Promise<DocumentPageDto<T>> {
  return apiGet<DocumentPageDto<T>>(pagedPath(path, query, limit, offset));
}

/** One page of a document list; keyed under `queryKey` so the list's mutations (which invalidate it) refresh it. */
export function useDocumentPage<T>(queryKey: readonly unknown[], path: string, query: ListQuery, page: { limit: number; offset: number }, enabled = true) {
  return useQuery({
    queryKey: [...queryKey, 'page', query, page],
    queryFn: () => fetchDocumentPage<T>(path, query, page.limit, page.offset),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** URL params every server document list reads; a change goes back to page 1. */
const BASE_FILTER_KEYS = ['status', 'from', 'to', 'branch', 'party'] as const;

export interface ServerDocumentListProps<Row extends { id: string; branchId?: string | null }, Tab extends string> {
  title: string;
  description?: string;
  /** Inside another page (e.g. one tab of it): no page header; export goes in the toolbar. */
  embedded?: boolean;
  /** "New …" button, shown in the header and in the empty state. */
  newButton?: ReactNode;
  /** Header buttons besides export and new. */
  headerActions?: ReactNode;
  /** API path of the list, e.g. '/quotations'. */
  path: string;
  /** The list's React Query key prefix (what its mutations invalidate). */
  queryKey: readonly unknown[];
  tabs: readonly Tab[];
  tabLabel: (tab: Tab) => string;
  /** API filters of a tab; default `status=<tab>` ('all' = none). */
  tabQuery?: (tab: Tab) => ListQuery;
  /** Fixed API filters of this page (e.g. a payment method). */
  baseQuery?: ListQuery;
  /** Extra URL params this page filters by, and the API query they make. */
  extraFilterKeys?: readonly string[];
  extraQuery?: (params: URLSearchParams) => ListQuery;
  /** Extra toolbar controls (they read / write the URL through `update`). */
  toolbarExtra?: (ctx: { params: URLSearchParams; update: (changes: Record<string, string | null>) => void }) => ReactNode;
  /** The party filter's API key (`?party=` in the URL): a customer / supplier search box in the toolbar. */
  partyKey?: 'customerId' | 'supplierId';
  /** Whether the list has the branch filter (default true). */
  branches?: boolean;
  /** Whether rows show a branch column (default true; off when the branch comes from elsewhere, e.g. the warehouse). */
  branchColumn?: boolean;
  /** Whether the date filter is shown (default true). */
  dates?: boolean;
  columns: ColumnDef<Row>[];
  /** Where the branch column goes (default after the first two columns). */
  branchColumnAt?: number;
  searchPlaceholder: string;
  onRowClick?: (row: Row) => void;
  empty?: { icon: ReactNode; title: string; description: string };
  /** Totals line for the whole result (lists whose documents carry an amount). */
  totals?: { count: (count: number) => string; outstanding?: string };
  exportSpec: { fileName: string; header: string[]; row: (row: Row) => Cell[] };
}

export function ServerDocumentList<Row extends { id: string; branchId?: string | null }, Tab extends string>(props: ServerDocumentListProps<Row, Tab>) {
  const { t } = useTranslation();
  const filterKeys = useMemo(() => [...BASE_FILTER_KEYS, ...(props.extraFilterKeys ?? [])], [props.extraFilterKeys]);
  const list = useServerListParams(filterKeys);
  const { params, update } = list;
  const rawStatus = params.get('status') as Tab | null;
  const allTab = props.tabs[0]!;
  const status: Tab = rawStatus && props.tabs.includes(rawStatus) ? rawStatus : allTab;
  const party = params.get('party');
  const branchId = params.get('branch');
  const { tabQuery, baseQuery, extraQuery, partyKey } = props;
  const query = useMemo<ListQuery>(
    () => ({
      ...baseQuery,
      ...(tabQuery ? tabQuery(status) : status === allTab ? {} : { status }),
      fromDate: params.get('from') ?? undefined,
      toDate: params.get('to') ?? undefined,
      branchId: branchId ?? undefined,
      ...(partyKey && party ? { [partyKey]: party } : {}),
      ...(extraQuery ? extraQuery(params) : {}),
      q: list.committedSearch || undefined,
    }),
    [baseQuery, tabQuery, extraQuery, status, allTab, params, branchId, partyKey, party, list.committedSearch],
  );
  const { data: page, isLoading } = useDocumentPage<Row>(props.queryKey, props.path, query, { limit: list.pageSize, offset: list.offset });
  const branch = useBranchColumn<Row>();
  const [exporting, setExporting] = useState(false);

  async function exportAll() {
    setExporting(true);
    try {
      const { rows, truncated } = await fetchAllPages((limit, offset) => fetchDocumentPage<Row>(props.path, query, limit, offset));
      downloadXlsx(props.exportSpec.fileName, props.exportSpec.header, rows.map(props.exportSpec.row));
      if (truncated) toast.warning(t('list.export.truncated', { count: EXPORT_MAX_ROWS }));
    } catch {
      toast.error(t('list.export.error'));
    } finally {
      setExporting(false);
    }
  }

  const at = props.branchColumnAt ?? 2;
  const columns = props.branches === false || props.branchColumn === false ? props.columns : [...props.columns.slice(0, at), ...branch.columns, ...props.columns.slice(at)];
  const unfiltered = status === allTab && !list.committedSearch && !params.get('from') && !params.get('to') && !party && !branchId;

  const exportButton = <ExportButton onClick={() => void exportAll()} busy={exporting} disabled={!page?.total} />;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {props.embedded ? null : (
        <PageHeader
          title={props.title}
          description={props.description}
          actions={
            <div className="flex flex-wrap gap-2">
              {props.headerActions}
              {exportButton}
              {props.newButton}
            </div>
          }
        />
      )}
      {props.totals ? (
        <ListTotals totals={page?.totals ?? []} countLabel={props.totals.count} outstandingLabel={props.totals.outstanding} />
      ) : null}
      <DataTable
        columns={columns}
        data={page?.items ?? []}
        isLoading={isLoading}
        server={serverPaging(list, page?.total ?? 0)}
        searchable
        searchPlaceholder={props.searchPlaceholder}
        onRowClick={props.onRowClick}
        emptyState={
          unfiltered && props.empty ? (
            <EmptyState icon={props.empty.icon} title={props.empty.title} description={props.empty.description} action={props.newButton} />
          ) : undefined
        }
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            {props.branches === false ? null : <BranchFilter compact value={branchId} onChange={(value) => update({ branch: value })} />}
            {props.partyKey ? <PartyFilter kind={props.partyKey} value={party} onChange={(id) => update({ party: id })} /> : null}
            {props.dates === false ? null : (
              <DateRangeFilter from={params.get('from')} to={params.get('to')} onChange={(from, to) => update({ from, to })} />
            )}
            <StatusTabs
              tabs={props.tabs}
              value={status}
              onChange={(tab) => update({ status: tab === allTab ? null : tab })}
              label={props.tabLabel}
              counts={page?.statusCounts as Partial<Record<Tab, number>> | undefined}
            />
            {props.toolbarExtra ? props.toolbarExtra({ params, update }) : null}
            {props.embedded ? exportButton : null}
          </div>
        }
      />
    </div>
  );
}

/**
 * "كل العملاء / كل الموردين" or one of them, searched on the server (the shared PartyPicker). Shown only to a user
 * who may read the parties — a storekeeper on the deliveries list doesn't get a customer box that would be refused.
 */
export function PartyFilter({ kind, value, onChange }: { kind: 'customerId' | 'supplierId'; value: string | null; onChange: (id: string | null) => void }) {
  const { t } = useTranslation();
  const customers = kind === 'customerId';
  const allowed = useHasPermission(customers ? SALES.view : PURCH.view);
  if (!allowed) return null;
  const placeholder = t(customers ? 'list.party.allCustomers' : 'list.party.allSuppliers');
  return (
    <div className="flex items-center gap-1">
      <PartyPicker
        className="w-56 [&_[role=combobox]]:h-9"
        remote={customers ? { path: '/customers', queryKey: 'customers' } : { path: '/suppliers', queryKey: 'suppliers' }}
        value={value}
        onChange={(id) => onChange(id)}
        labels={{ placeholder, search: t('list.party.search'), new: '', name: '', phone: '', created: () => '', moreLater: '' }}
      />
      {value ? (
        <Button variant="ghost" size="icon-sm" aria-label={t('list.party.clear')} onClick={() => onChange(null)}>
          <X />
        </Button>
      ) : null}
    </div>
  );
}
