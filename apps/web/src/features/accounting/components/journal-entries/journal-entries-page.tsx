import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type {
  BulkPostJournalEntriesResultDto,
  JournalEntryListItemDto,
  JournalEntrySource,
  JournalEntryStatus,
} from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  toast,
  useHasPermission,
} from '@erp-platform/ui';
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';

import {
  useBulkPostJournalEntries,
  useJournalEntriesPage,
  type JournalEntryPageFilters,
} from '../../api/journal-entries/queries';
import { formatDate } from '../../../../lib/format-date';
import { decimalToMinorUnits } from '../../../../lib/money';
import { ApiError } from '../../../../lib/api-client';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { useBranches } from '../../../settings/queries';
import { AccountPicker } from '../account-picker';
import {
  JOURNAL_ENTRY_STATUS_VARIANT,
  JOURNAL_SOURCE_TYPES,
  journalEntryStatusLabelKey,
  sourceRefKey,
} from './journal-entry-status';

const STATUS_TABS: Array<JournalEntryStatus | 'all'> = ['all', 'draft', 'posted', 'cancelled'];
const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const ALL = '__all__';
/** URL params that are filters (a change resets the page and the selection). */
const FILTER_KEYS = ['status', 'source', 'sourceType', 'from', 'to', 'q', 'number', 'account', 'min', 'max', 'branch'] as const;

/** "1,250.50" → minor units, or undefined when empty / not a number (the filter is then ignored). */
function amountParam(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const minor = decimalToMinorUnits(value);
    return minor.startsWith('-') ? undefined : minor;
  } catch {
    return undefined;
  }
}

/** A text box that writes to the URL a moment after the user stops typing. */
function useDebouncedParam(value: string, apply: (value: string) => void, delay = 350) {
  const [draft, setDraft] = useState(value);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const timer = window.setTimeout(() => applyRef.current(draft), delay);
    return () => window.clearTimeout(timer);
  }, [draft, value, delay]);
  return [draft, setDraft] as const;
}

/**
 * القيود اليومية — paged and filtered on the server (status, source, document type, dates,
 * number, description, account, amount, branch), newest first. Drafts can be selected and
 * posted together; a row opens the entry.
 */
export function JournalEntriesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const canManage = useHasPermission('accounting.manage');
  const { data: branches = [] } = useBranches();
  const bulkPost = useBulkPostJournalEntries();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [failures, setFailures] = useState<BulkPostJournalEntriesResultDto['results']>([]);

  const status = (params.get('status') as JournalEntryStatus | null) ?? 'all';
  const pageSize = PAGE_SIZES.includes(Number(params.get('size'))) ? Number(params.get('size')) : DEFAULT_PAGE_SIZE;
  const pageIndex = Math.max(0, Number(params.get('page') ?? '1') - 1 || 0);

  const filters = useMemo<JournalEntryPageFilters>(
    () => ({
      status: status === 'all' ? undefined : status,
      source: (params.get('source') as JournalEntrySource | null) ?? undefined,
      sourceType: params.get('sourceType') ?? undefined,
      fromDate: params.get('from') ?? undefined,
      toDate: params.get('to') ?? undefined,
      search: params.get('q') ?? undefined,
      entryNumber: params.get('number') ?? undefined,
      accountId: params.get('account') ?? undefined,
      minAmountMinorUnits: amountParam(params.get('min')),
      maxAmountMinorUnits: amountParam(params.get('max')),
      branchId: params.get('branch') ?? undefined,
    }),
    [params, status],
  );
  const { data, isLoading, isFetching } = useJournalEntriesPage(filters, { limit: pageSize, offset: pageIndex * pageSize });
  const entries = data?.items ?? [];
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  /** Sets (or clears) URL params; any filter change goes back to page 1 and drops the selection. */
  function update(changes: Record<string, string | null | undefined>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === undefined || value === '' || value === ALL) next.delete(key);
      else next.set(key, value);
    }
    if (Object.keys(changes).some((key) => (FILTER_KEYS as readonly string[]).includes(key) || key === 'size')) next.delete('page');
    setParams(next, { replace: true });
  }

  // The selection belongs to the rows on screen.
  const pageKey = params.toString();
  useEffect(() => setSelected(new Set()), [pageKey]);

  const [search, setSearch] = useDebouncedParam(params.get('q') ?? '', (value) => update({ q: value }));
  const [number, setNumber] = useDebouncedParam(params.get('number') ?? '', (value) => update({ number: value }));
  const [minAmount, setMinAmount] = useDebouncedParam(params.get('min') ?? '', (value) => update({ min: value }));
  const [maxAmount, setMaxAmount] = useDebouncedParam(params.get('max') ?? '', (value) => update({ max: value }));

  const drafts = entries.filter((entry) => entry.status === 'draft');
  const allDraftsSelected = drafts.length > 0 && drafts.every((entry) => selected.has(entry.id));
  const hasFilters = FILTER_KEYS.some((key) => key !== 'status' && params.get(key));
  const branchNames = useMemo(() => new Map(branches.map((b) => [b.id, b.name])), [branches]);
  const showBranch = branches.length > 1;

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function postSelected() {
    const ids = drafts.filter((entry) => selected.has(entry.id)).map((entry) => entry.id);
    if (ids.length === 0) return;
    if (!(await confirmDialog(t('accounting.journalEntries.bulkPostConfirm', { count: ids.length })))) return;
    try {
      const result = await bulkPost.mutateAsync(ids);
      setSelected(new Set());
      if (result.failed === 0) {
        toast.success(t('accounting.journalEntries.bulkPostDone', { count: result.posted }));
      } else {
        toast.warning(t('accounting.journalEntries.bulkPostPartial', { posted: result.posted, failed: result.failed }));
        setFailures(result.results.filter((r) => !r.ok));
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('accounting.journalEntries.bulkPostError'));
    }
  }

  function sourceLabel(entry: JournalEntryListItemDto): string {
    return entry.sourceReferenceType
      ? t(`accounting.journalEntries.sourceRef.${sourceRefKey(entry.sourceReferenceType)}`, {
          defaultValue: t(`accounting.journalEntries.sourceValue.${entry.source}`),
        })
      : t(`accounting.journalEntries.sourceValue.${entry.source}`);
  }

  const columnCount = 6 + (canManage ? 1 : 0) + (showBranch ? 1 : 0);
  const from = total === 0 ? 0 : pageIndex * pageSize + 1;
  const to = Math.min(total, (pageIndex + 1) * pageSize);

  return (
    <div className="grid gap-5">
      <PageHeader
        title={t('accounting.tabs.journalEntries')}
        description={t('accounting.journalEntries.subtitle')}
        actions={
          <Can permission="accounting.manage">
            <Button asChild>
              <Link to="/accounting/journal-entries/new">
                <Plus className="me-1 h-4 w-4" />
                {t('accounting.journalEntries.newEntry')}
              </Link>
            </Button>
          </Can>
        }
      />

      <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-card">
        <div className="grid gap-3 border-b p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1 rounded-lg bg-muted p-1">
              {STATUS_TABS.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => update({ status: tab === 'all' ? null : tab })}
                  className={cn(
                    'rounded-md px-3 py-1 text-sm font-medium transition-colors',
                    status === tab ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {tab === 'all' ? t('accounting.journalEntries.allStatuses') : t(journalEntryStatusLabelKey(tab))}
                </button>
              ))}
            </div>
            <Input
              className="h-9 w-56"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('accounting.journalEntries.search')}
              aria-label={t('accounting.journalEntries.search')}
            />
            <Input
              className="h-9 w-36"
              dir="ltr"
              value={number}
              onChange={(event) => setNumber(event.target.value)}
              placeholder={t('accounting.journalEntries.entryNumber')}
              aria-label={t('accounting.journalEntries.entryNumber')}
            />
            {selected.size > 0 ? (
              <Can permission="accounting.manage">
                <Button className="ms-auto" disabled={bulkPost.isPending} onClick={() => void postSelected()}>
                  {t('accounting.journalEntries.bulkPost', { count: selected.size })}
                </Button>
              </Can>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={params.get('source') ?? ALL} onValueChange={(value) => update({ source: value, sourceType: null })}>
              <SelectTrigger className="h-9 w-36" aria-label={t('accounting.journalEntries.source')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('accounting.journalEntries.filters.allSources')}</SelectItem>
                <SelectItem value="manual">{t('accounting.journalEntries.sourceValue.manual')}</SelectItem>
                <SelectItem value="auto">{t('accounting.journalEntries.sourceValue.auto')}</SelectItem>
              </SelectContent>
            </Select>
            {params.get('source') !== 'manual' ? (
              <Select value={params.get('sourceType') ?? ALL} onValueChange={(value) => update({ sourceType: value })}>
                <SelectTrigger className="h-9 w-48" aria-label={t('accounting.journalEntries.filters.sourceType')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t('accounting.journalEntries.filters.allSourceTypes')}</SelectItem>
                  {JOURNAL_SOURCE_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {t(`accounting.journalEntries.sourceRef.${type}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <label className="flex items-center gap-1 text-sm text-muted-foreground">
              {t('accounting.journalEntries.filters.fromDate')}
              <Input
                type="date"
                className="h-9 w-40"
                value={params.get('from') ?? ''}
                onChange={(event) => update({ from: event.target.value })}
              />
            </label>
            <label className="flex items-center gap-1 text-sm text-muted-foreground">
              {t('accounting.journalEntries.filters.toDate')}
              <Input
                type="date"
                className="h-9 w-40"
                value={params.get('to') ?? ''}
                onChange={(event) => update({ to: event.target.value })}
              />
            </label>
            <div className="flex items-center gap-1">
              <AccountPicker
                className="h-9 w-60"
                value={params.get('account')}
                onChange={(accountId) => update({ account: accountId })}
                placeholder={t('accounting.journalEntries.filters.account')}
                aria-label={t('accounting.journalEntries.filters.account')}
              />
              {params.get('account') ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9"
                  aria-label={t('accounting.journalEntries.filters.clearAccount')}
                  onClick={() => update({ account: null })}
                >
                  <X className="h-4 w-4" />
                </Button>
              ) : null}
            </div>
            <Input
              className="h-9 w-28"
              dir="ltr"
              inputMode="decimal"
              value={minAmount}
              onChange={(event) => setMinAmount(event.target.value)}
              placeholder={t('accounting.journalEntries.filters.minAmount')}
              aria-label={t('accounting.journalEntries.filters.minAmount')}
            />
            <Input
              className="h-9 w-28"
              dir="ltr"
              inputMode="decimal"
              value={maxAmount}
              onChange={(event) => setMaxAmount(event.target.value)}
              placeholder={t('accounting.journalEntries.filters.maxAmount')}
              aria-label={t('accounting.journalEntries.filters.maxAmount')}
            />
            {showBranch ? (
              <Select value={params.get('branch') ?? ALL} onValueChange={(value) => update({ branch: value })}>
                <SelectTrigger className="h-9 w-44" aria-label={t('branches.label')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t('branches.all')}</SelectItem>
                  {branches.map((branch) => (
                    <SelectItem key={branch.id} value={branch.id}>
                      {branch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            {hasFilters ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  update(Object.fromEntries(FILTER_KEYS.filter((key) => key !== 'status').map((key) => [key, null])))
                }
              >
                {t('accounting.journalEntries.filters.clear')}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                {canManage ? (
                  <TableHead className="w-10">
                    <Checkbox
                      checked={allDraftsSelected}
                      disabled={drafts.length === 0}
                      onCheckedChange={(checked) =>
                        setSelected(checked === true ? new Set(drafts.map((entry) => entry.id)) : new Set())
                      }
                      aria-label={t('accounting.journalEntries.selectAllDrafts')}
                    />
                  </TableHead>
                ) : null}
                <TableHead>{t('accounting.journalEntries.entryNumber')}</TableHead>
                <TableHead>{t('accounting.journalEntries.entryDate')}</TableHead>
                {showBranch ? <TableHead>{t('branches.label')}</TableHead> : null}
                <TableHead>{t('accounting.journalEntries.description')}</TableHead>
                <TableHead>{t('accounting.journalEntries.source')}</TableHead>
                <TableHead className={AMOUNT_CELL}>{t('accounting.journalEntries.totalAmount')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 8 }, (_, index) => (
                  <TableRow key={index}>
                    <TableCell colSpan={columnCount}>
                      <Skeleton className="h-5 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : entries.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columnCount} className="py-10 text-center text-muted-foreground">
                    {t('common.noResults')}
                  </TableCell>
                </TableRow>
              ) : (
                entries.map((entry) => (
                  <TableRow
                    key={entry.id}
                    className={cn('cursor-pointer', selected.has(entry.id) && 'bg-muted/50')}
                    onClick={() => navigate(`/accounting/journal-entries/${entry.id}`)}
                  >
                    {canManage ? (
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        {entry.status === 'draft' ? (
                          <Checkbox
                            checked={selected.has(entry.id)}
                            onCheckedChange={(checked) => toggle(entry.id, checked === true)}
                            aria-label={t('accounting.journalEntries.selectRow', { number: entry.entryNumber })}
                          />
                        ) : null}
                      </TableCell>
                    ) : null}
                    <TableCell className="font-medium">{entry.entryNumber}</TableCell>
                    <TableCell className="tabular-nums">{formatDate(entry.entryDate)}</TableCell>
                    {showBranch ? (
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {entry.branchId ? (branchNames.get(entry.branchId) ?? '') : ''}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <span className="line-clamp-1">{entry.description ?? '—'}</span>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{sourceLabel(entry)}</TableCell>
                    <TableCell className={AMOUNT_CELL}>
                      <Amount value={entry.totalAmount.amountMinorUnits} hideCurrency />
                    </TableCell>
                    <TableCell>
                      <Badge variant={JOURNAL_ENTRY_STATUS_VARIANT[entry.status]} dot>
                        {t(journalEntryStatusLabelKey(entry.status))}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-3 py-2 text-sm text-muted-foreground">
          <span className={cn(isFetching && !isLoading && 'opacity-60')}>
            {t('accounting.journalEntries.pageInfo', { from, to, total })}
          </span>
          <div className="flex items-center gap-2">
            <Select value={String(pageSize)} onValueChange={(value) => update({ size: value === String(DEFAULT_PAGE_SIZE) ? null : value })}>
              <SelectTrigger className="h-8 w-20" aria-label={t('accounting.journalEntries.pageSize')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8"
              disabled={pageIndex === 0}
              onClick={() => update({ page: pageIndex === 1 ? null : String(pageIndex) })}
              aria-label={t('accounting.journalEntries.prevPage')}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            <span className="tabular-nums">
              {pageIndex + 1} / {pageCount}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8"
              disabled={pageIndex + 1 >= pageCount}
              onClick={() => update({ page: String(pageIndex + 2) })}
              aria-label={t('accounting.journalEntries.nextPage')}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={failures.length > 0} onOpenChange={(open) => !open && setFailures([])}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('accounting.journalEntries.bulkPostFailuresTitle')}</DialogTitle>
          </DialogHeader>
          <ul className="grid max-h-96 gap-2 overflow-y-auto text-sm">
            {failures.map((failure) => (
              <li key={failure.id} className="rounded-md border p-2">
                <Link to={`/accounting/journal-entries/${failure.id}`} className="font-medium text-primary hover:underline">
                  {failure.entryNumber ?? failure.id}
                </Link>
                <p className="text-muted-foreground">{failure.message ?? t('accounting.journalEntries.bulkPostError')}</p>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}
