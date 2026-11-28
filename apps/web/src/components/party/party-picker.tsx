import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { DocumentPageDto } from '@erp-platform/contracts';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  cn,
  toast,
} from '@erp-platform/ui';
import { UserPlus } from 'lucide-react';

import { ApiError, apiGet } from '../../lib/api-client';
import { normalizeForSearch } from '../../lib/search-normalize';

/** What a customer or a supplier has in common for picking one. */
export interface PickableParty {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  contactPerson: string | null;
  isActive: boolean;
}

export interface PartyPickerLabels {
  placeholder: string;
  search: string;
  new: string;
  name: string;
  phone: string;
  created: (name: string) => string;
  moreLater: string;
}

/** Code / phone first (what a cashier types), then name. */
function searchParties<T extends PickableParty>(items: readonly T[], query: string): T[] {
  const raw = query.trim();
  const needle = normalizeForSearch(raw);
  const digits = raw.replace(/\D/g, '');
  const exact = items.filter(
    (p) => p.code === raw || (digits.length >= 4 && (p.phone ?? '').replace(/\D/g, '').endsWith(digits)),
  );
  const rest = items.filter(
    (p) => !exact.includes(p) && normalizeForSearch(`${p.code} ${p.name} ${p.phone ?? ''} ${p.contactPerson ?? ''}`).includes(needle),
  );
  return [...exact, ...rest];
}

/** Server-side search results: already matched, so only rank them — exact code / phone first. */
function rankParties<T extends PickableParty>(items: readonly T[], query: string): T[] {
  const raw = query.trim();
  const digits = raw.replace(/\D/g, '');
  const exact = items.filter((p) => p.code === raw || (digits.length >= 4 && (p.phone ?? '').replace(/\D/g, '').endsWith(digits)));
  return [...exact, ...items.filter((p) => !exact.includes(p))];
}

/** Rows a server-side picker loads per search. */
const REMOTE_PICKER_SIZE = 30;

/**
 * The picker's rows from the server (gap #59): active parties matching what is typed (the API folds Arabic spelling
 * like the in-browser search did), plus the current value even when it isn't among them — never the whole list.
 */
function useRemoteParties<T extends PickableParty>(remote: { path: string; queryKey: string } | undefined, value: string | null | undefined, query: string) {
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  const results = useQuery({
    queryKey: [remote?.queryKey, 'picker', debounced],
    queryFn: () => {
      const params = new URLSearchParams({ limit: String(REMOTE_PICKER_SIZE), offset: '0', status: 'active' });
      if (debounced) params.set('q', debounced);
      return apiGet<DocumentPageDto<T>>(`${remote!.path}?${params.toString()}`);
    },
    enabled: Boolean(remote),
    placeholderData: keepPreviousData,
  });
  const rows = results.data?.items ?? [];
  const missing = Boolean(remote && value && !rows.some((p) => p.id === value));
  const selected = useQuery({
    queryKey: [remote?.queryKey, value],
    queryFn: () => apiGet<T>(`${remote!.path}/${value}`),
    enabled: missing,
  });
  return missing && selected.data ? [selected.data, ...rows] : rows;
}

/**
 * The shared party field behind CustomerPicker (sales) and SupplierPicker (purchases): searchable
 * by code, name and phone, active parties only (plus the current value), and an optional
 * "+ new" that creates one with just a name and a phone without leaving the document.
 */
export function PartyPicker<T extends PickableParty>({
  items,
  remote,
  value,
  onChange,
  labels,
  onCreate,
  className,
  disabled,
}: {
  /** Every party, searched in the browser — or omit it and pass `remote`. */
  items?: readonly T[] | undefined;
  /** Server-side search on a paged list endpoint (`/customers`, `/suppliers`) and its React Query key. */
  remote?: { path: string; queryKey: string };
  value: string | null | undefined;
  onChange: (id: string, party: T) => void;
  labels: PartyPickerLabels;
  /** Quick create; omitted (e.g. no permission) hides the "+" button. */
  onCreate?: (input: { name: string; phone: string | null }) => Promise<T>;
  className?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const remoteRows = useRemoteParties<T>(remote, value, query);
  const active = (remote ? remoteRows : (items ?? [])).filter((p) => p.isActive || p.id === value);

  return (
    <div className={cn('flex items-center gap-1.5', className)}>
      <Combobox
        items={active}
        value={value}
        onValueChange={(id, party) => onChange(id, party)}
        getValue={(p) => p.id}
        getLabel={(p) => p.name}
        search={remote ? rankParties : searchParties}
        onQueryChange={remote ? setQuery : undefined}
        renderItem={(p) => (
          <span className="flex min-w-0 items-center gap-2">
            <span className="w-16 shrink-0 tabular-nums text-muted-foreground">{p.code}</span>
            <span className="truncate">{p.name}</span>
            {p.phone ? <span dir="ltr" className="ms-auto shrink-0 text-xs text-muted-foreground">{p.phone}</span> : null}
          </span>
        )}
        placeholder={labels.placeholder}
        searchPlaceholder={labels.search}
        emptyText={t('common.noResults')}
        disabled={disabled}
        aria-label={labels.placeholder}
      />
      {onCreate && !disabled ? (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-10 w-10 shrink-0"
          title={labels.new}
          onClick={() => setCreating(true)}
        >
          <UserPlus className="h-4 w-4" />
        </Button>
      ) : null}
      {onCreate ? (
        <QuickPartyDialog
          open={creating}
          onOpenChange={setCreating}
          labels={labels}
          onCreate={onCreate}
          onCreated={(party) => onChange(party.id, party)}
        />
      ) : null}
    </div>
  );
}

function QuickPartyDialog<T extends PickableParty>({
  open,
  onOpenChange,
  labels,
  onCreate,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  labels: PartyPickerLabels;
  onCreate: (input: { name: string; phone: string | null }) => Promise<T>;
  onCreated: (party: T) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const party = await onCreate({ name: name.trim(), phone: phone.trim() || null });
      toast.success(labels.created(party.name));
      onCreated(party);
      setName('');
      setPhone('');
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{labels.new}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void submit();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="quick-party-name">{labels.name}</Label>
            <Input id="quick-party-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="quick-party-phone">{labels.phone}</Label>
            <Input id="quick-party-phone" dir="ltr" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground">{labels.moreLater}</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!name.trim() || saving}>
              {t('common.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
