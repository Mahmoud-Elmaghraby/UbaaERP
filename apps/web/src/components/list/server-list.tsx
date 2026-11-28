import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { PageCurrencyTotalsDto } from '@erp-platform/contracts';
import { Button, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@erp-platform/ui';
import { Download } from 'lucide-react';

import { Amount } from '../amount';
import { toIsoDate, todayIso } from '../../lib/format-date';

/**
 * Shared pieces of a server-paged list (gaps #59 / #83): the page, page size, search and filters live in the URL
 * (shareable, survive a refresh); a filter change goes back to page 1; the search is sent a moment after typing stops.
 */
export const LIST_PAGE_SIZES = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 50;

export function useServerListParams(filterKeys: readonly string[]) {
  const [params, setParams] = useSearchParams();
  const pageSize = LIST_PAGE_SIZES.includes(Number(params.get('size'))) ? Number(params.get('size')) : DEFAULT_PAGE_SIZE;
  const pageIndex = Math.max(0, Number(params.get('page') ?? '1') - 1 || 0);

  /** Sets or clears URL params; a filter or page-size change goes back to page 1. */
  function update(changes: Record<string, string | null | undefined>) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null || value === undefined || value === '') next.delete(key);
          else next.set(key, value);
        }
        if (Object.keys(changes).some((key) => filterKeys.includes(key) || key === 'size' || key === 'q')) next.delete('page');
        return next;
      },
      { replace: true },
    );
  }

  const committedSearch = params.get('q') ?? '';
  const [search, setSearch] = useState(committedSearch);
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(() => setSearch(committedSearch), [committedSearch]);
  useEffect(() => {
    if (search === committedSearch) return;
    const timer = window.setTimeout(() => updateRef.current({ q: search.trim() }), 350);
    return () => window.clearTimeout(timer);
  }, [search, committedSearch]);

  return {
    params,
    update,
    pageIndex,
    pageSize,
    offset: pageIndex * pageSize,
    search,
    setSearch,
    committedSearch,
  };
}

/** DataTable's server-paging prop from the URL state and the page's total. */
export function serverPaging(list: ReturnType<typeof useServerListParams>, total: number) {
  return {
    total,
    pageIndex: list.pageIndex,
    pageSize: list.pageSize,
    onPageChange: (pageIndex: number) => list.update({ page: pageIndex === 0 ? null : String(pageIndex + 1) }),
    onPageSizeChange: (size: number) => list.update({ size: String(size) }),
    search: list.search,
    onSearchChange: list.setSearch,
  };
}

type DatePreset = 'all' | 'today' | 'month' | 'last_month' | 'custom';

function presetRange(preset: DatePreset): { from: string | null; to: string | null } {
  const today = new Date();
  if (preset === 'today') return { from: todayIso(), to: todayIso() };
  if (preset === 'month') return { from: toIsoDate(new Date(today.getFullYear(), today.getMonth(), 1)), to: todayIso() };
  if (preset === 'last_month') {
    return {
      from: toIsoDate(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
      to: toIsoDate(new Date(today.getFullYear(), today.getMonth(), 0)),
    };
  }
  return { from: null, to: null };
}

function presetOf(from: string | null, to: string | null): DatePreset {
  if (!from && !to) return 'all';
  for (const preset of ['today', 'month', 'last_month'] as const) {
    const range = presetRange(preset);
    if (range.from === from && range.to === to) return preset;
  }
  return 'custom';
}

/** "كل التواريخ / النهارده / الشهر ده / الشهر اللي فات / فترة" — the document-date filter, kept in `from` / `to`. */
export function DateRangeFilter({ from, to, onChange }: { from: string | null; to: string | null; onChange: (from: string | null, to: string | null) => void }) {
  const { t } = useTranslation();
  const [custom, setCustom] = useState(false);
  const preset = custom ? 'custom' : presetOf(from, to);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={preset}
        onValueChange={(value) => {
          const next = value as DatePreset;
          setCustom(next === 'custom');
          if (next !== 'custom') {
            const range = presetRange(next);
            onChange(range.from, range.to);
          }
        }}
      >
        <SelectTrigger className="h-9 w-40" aria-label={t('list.dates.label')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(['all', 'today', 'month', 'last_month', 'custom'] as const).map((value) => (
            <SelectItem key={value} value={value}>
              {t(`list.dates.${value}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {preset === 'custom' ? (
        <>
          <Input type="date" className="h-9 w-40" value={from ?? ''} aria-label={t('list.dates.from')} onChange={(e) => onChange(e.target.value || null, to)} />
          <Input type="date" className="h-9 w-40" value={to ?? ''} aria-label={t('list.dates.to')} onChange={(e) => onChange(from, e.target.value || null)} />
        </>
      ) : null}
    </div>
  );
}

/** "١٢٣ فاتورة · الإجمالي … · المتبقي …" for the whole filtered result, per currency. */
export function ListTotals({ totals, countLabel, outstandingLabel }: { totals: PageCurrencyTotalsDto[]; countLabel: (count: number) => string; outstandingLabel?: string }) {
  const { t } = useTranslation();
  const lines = useMemo(() => totals.filter((row) => row.count > 0), [totals]);
  if (lines.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-xl border bg-card px-4 py-3 text-sm shadow-card">
      {lines.map((row) => (
        <div key={row.currency} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="font-medium">{countLabel(row.count)}</span>
          <span className="text-muted-foreground">
            {t('list.totals.total')}: <Amount value={row.totalMinorUnits} currency={row.currency} />
          </span>
          {outstandingLabel ? (
            <span className="text-muted-foreground">
              {outstandingLabel}: <Amount value={row.outstandingMinorUnits} currency={row.currency} />
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Rows the Excel export takes at most — beyond that the user narrows the filter. */
export const EXPORT_MAX_ROWS = 20_000;

/** Every row of the filtered result, page by page (200 at a time), up to EXPORT_MAX_ROWS. */
export async function fetchAllPages<T>(fetchPage: (limit: number, offset: number) => Promise<{ items: T[]; total: number }>): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  let total = Infinity;
  while (rows.length < Math.min(total, EXPORT_MAX_ROWS)) {
    const page = await fetchPage(200, rows.length);
    total = page.total;
    rows.push(...page.items);
    if (page.items.length === 0) break;
  }
  return { rows: rows.slice(0, EXPORT_MAX_ROWS), truncated: total > EXPORT_MAX_ROWS };
}

export function ExportButton({ onClick, busy, disabled }: { onClick: () => void; busy: boolean; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <Button variant="outline" onClick={onClick} disabled={busy || disabled}>
      <Download />
      {busy ? t('list.export.busy') : t('list.export.label')}
    </Button>
  );
}
