import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, UserPlus } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SfCustomerStatus, SfInviteIssuedDto, SfPanelCustomerDto, SfResetIssuedDto, SfSourceCustomerDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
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
  Tabs,
  TabsList,
  TabsTrigger,
  toast,
} from '@erp-platform/ui';
import { api, errorText } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { Page } from './page';

const FILTERS = ['all', 'pending_approval', 'active', 'invited', 'disabled'] as const;
const STATUS_VARIANT: Record<SfCustomerStatus, 'neutral' | 'info' | 'success' | 'danger' | 'warning'> = {
  invited: 'info',
  pending_approval: 'warning',
  active: 'success',
  rejected: 'neutral',
  disabled: 'danger',
};
interface Branch {
  id: string;
  name: string;
  active: boolean;
}

function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => api.get<Branch[]>('/panel/v1/branches') });
}

/** Searches the ERP's customers (2+ characters) and lets staff pick one that is not linked yet. */
function SourceCustomerPicker({ value, onChange, initialQuery = '' }: { value: string | null; onChange: (customer: SfSourceCustomerDto) => void; initialQuery?: string }) {
  const { t } = useTranslation();
  const [q, setQ] = useState(initialQuery);
  const found = useQuery({
    queryKey: ['source-customers', q],
    queryFn: () => api.get<SfSourceCustomerDto[]>(`/panel/v1/source-customers?q=${encodeURIComponent(q.trim())}`),
    enabled: q.trim().length >= 2,
  });
  return (
    <div className="space-y-2">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('customers.pickSource')} />
      {found.isError && <p className="text-xs text-danger">{errorText(found.error)}</p>}
      <div className="max-h-48 space-y-1 overflow-auto">
        {(found.data ?? []).map((c) => (
          <button
            key={c.sourceCustomerId}
            type="button"
            disabled={c.linked}
            onClick={() => onChange(c)}
            className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-start text-sm disabled:opacity-50 ${value === c.sourceCustomerId ? 'border-primary bg-accent' : ''}`}
          >
            <span>{c.name}</span>
            <span dir="ltr" className="text-xs text-muted-foreground">
              {c.linked ? t('customers.linked') : c.phone ?? ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function BranchSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { t } = useTranslation();
  const branches = useBranches();
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger>
        <SelectValue placeholder={t('customers.branch')} />
      </SelectTrigger>
      <SelectContent>
        {(branches.data ?? [])
          .filter((b) => b.active)
          .map((b) => (
            <SelectItem key={b.id} value={b.id}>
              {b.name}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  );
}

/** A one-time code to hand over: an invite (new account) or a password reset (forgot password, no SMS). */
type Issued = { kind: 'invite' | 'reset'; code: string; expiresAt: Date };
const inviteIssued = (i: SfInviteIssuedDto): Issued => ({ kind: 'invite', code: i.inviteCode, expiresAt: i.expiresAt });

function IssuedCode({ issued, onClose }: { issued: Issued | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={issued !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(issued?.kind === 'reset' ? 'customers.resetPassword' : 'customers.invite')}</DialogTitle>
        </DialogHeader>
        {issued && (
          <div className="space-y-3">
            <p className="text-sm">{t(issued.kind === 'reset' ? 'customers.resetIssued' : 'customers.inviteIssued', { date: formatDateTime(issued.expiresAt) })}</p>
            <div className="flex items-center gap-2">
              <code dir="ltr" className="flex-1 rounded bg-muted px-3 py-2 text-center text-2xl font-bold tracking-widest">
                {issued.code}
              </code>
              <Button variant="outline" onClick={() => void navigator.clipboard.writeText(issued.code).then(() => toast.success(t('common.copied')))}>
                <Copy className="size-4" />
                {t('common.copy')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InviteDialog({ open, onClose, onIssued }: { open: boolean; onClose: () => void; onIssued: (issued: SfInviteIssuedDto) => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [shopName, setShopName] = useState('');
  const [phone, setPhone] = useState('');
  const [sourceCustomerId, setSource] = useState<string | null>(null);
  const [branch, setBranch] = useState('');
  const invite = useMutation({
    mutationFn: () =>
      api.post<SfInviteIssuedDto>('/panel/v1/customers/invites', {
        name: name.trim(),
        shopName: shopName.trim() || null,
        phone: phone.trim(),
        sourceCustomerId,
        defaultBranchId: branch,
      }),
    onSuccess: (issued) => {
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      setName('');
      setShopName('');
      setPhone('');
      setSource(null);
      onIssued(issued);
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const ready = name.trim().length >= 2 && phone.trim().length >= 10 && sourceCustomerId && branch;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('customers.invite')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="space-y-1">
            <Label>{t('customers.sourceCustomer')}</Label>
            <SourceCustomerPicker
              value={sourceCustomerId}
              onChange={(c) => {
                setSource(c.sourceCustomerId);
                // The ERP's name and phone as a starting point; staff can change both.
                if (!name.trim()) setName(c.name);
                if (!phone.trim() && c.phone) setPhone(c.phone);
              }}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="inv-name">{t('customers.name')}</Label>
              <Input id="inv-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="inv-shop">{t('customers.shopName')}</Label>
              <Input id="inv-shop" value={shopName} onChange={(e) => setShopName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="inv-phone">{t('customers.phone')}</Label>
              <Input id="inv-phone" dir="ltr" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="01xxxxxxxxx" />
            </div>
            <div className="space-y-1">
              <Label>{t('customers.branch')}</Label>
              <BranchSelect value={branch} onChange={setBranch} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button disabled={!ready || invite.isPending} onClick={() => invite.mutate()}>
            {t('customers.invite')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A sign-up request: suggestions by the same phone, but staff choose and confirm the link themselves. */
function ApproveDialog({ customer, onClose }: { customer: SfPanelCustomerDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [sourceCustomerId, setSource] = useState<string | null>(null);
  const [branch, setBranch] = useState('');
  const [reason, setReason] = useState('');
  const done = () => {
    void queryClient.invalidateQueries({ queryKey: ['customers'] });
    setSource(null);
    setReason('');
    onClose();
  };
  const approve = useMutation({
    mutationFn: () => api.post(`/panel/v1/customers/${customer!.id}/approve`, { sourceCustomerId, defaultBranchId: branch }),
    onSuccess: done,
    onError: (err) => toast.error(errorText(err)),
  });
  const reject = useMutation({
    mutationFn: () => api.post(`/panel/v1/customers/${customer!.id}/reject`, { reason: reason.trim() }),
    onSuccess: done,
    onError: (err) => toast.error(errorText(err)),
  });
  return (
    <Dialog open={customer !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {customer?.name} {customer?.shopName ? `— ${customer.shopName}` : ''}
          </DialogTitle>
        </DialogHeader>
        {customer && (
          <div className="grid gap-3">
            <p dir="ltr" className="text-end text-sm text-muted-foreground">
              {customer.phone}
            </p>
            <div className="space-y-1">
              <Label>{t('customers.sourceCustomer')}</Label>
              <p className="text-xs text-muted-foreground">{t('customers.suggestions')}</p>
              <SourceCustomerPicker key={customer.id} value={sourceCustomerId} onChange={(c) => setSource(c.sourceCustomerId)} initialQuery={customer.phone} />
            </div>
            <div className="space-y-1">
              <Label>{t('customers.branch')}</Label>
              <BranchSelect value={branch} onChange={setBranch} />
            </div>
            <Button disabled={!sourceCustomerId || !branch || approve.isPending} onClick={() => approve.mutate()}>
              {t('customers.approve')}
            </Button>
            <div className="flex gap-2 border-t pt-3">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('customers.rejectReason')} />
              <Button variant="outline" disabled={!reason.trim() || reject.isPending} onClick={() => reject.mutate()}>
                {t('customers.reject')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function CustomersPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('pending_approval');
  const [inviting, setInviting] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [reviewing, setReviewing] = useState<SfPanelCustomerDto | null>(null);
  const customers = useQuery({
    queryKey: ['customers', filter],
    queryFn: () => api.get<SfPanelCustomerDto[]>(`/panel/v1/customers${filter === 'all' ? '' : `?status=${filter}`}`),
  });
  const action = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: 'disable' | 'enable' | 'reinvite' | 'reset-password' }) =>
      api.post<SfInviteIssuedDto | SfResetIssuedDto | undefined>(`/panel/v1/customers/${id}/${kind}`),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      if (result && 'inviteCode' in result) setIssued(inviteIssued(result));
      if (result && 'resetCode' in result) setIssued({ kind: 'reset', code: result.resetCode, expiresAt: result.expiresAt });
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const rows = customers.data ?? [];

  return (
    <Page
      title={t('customers.title')}
      hint={t('customers.hint')}
      actions={
        <Button onClick={() => setInviting(true)}>
          <UserPlus className="size-4" />
          {t('customers.invite')}
        </Button>
      }
    >
      <Tabs value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
        <TabsList>
          {FILTERS.map((f) => (
            <TabsTrigger key={f} value={f}>
              {t(`customers.filters.${f}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Card className="overflow-hidden">
        {customers.isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : customers.isError ? (
          <EmptyState className="py-10" title={errorText(customers.error)} />
        ) : rows.length === 0 ? (
          <EmptyState className="py-10" title={t('common.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('customers.name')}</TableHead>
                <TableHead>{t('customers.phone')}</TableHead>
                <TableHead>{t('customers.origin')}</TableHead>
                <TableHead>{t('customers.status')}</TableHead>
                <TableHead>{t('customers.created')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>
                    <div className="font-medium">{c.name}</div>
                    {c.shopName && <div className="text-xs text-muted-foreground">{c.shopName}</div>}
                  </TableCell>
                  <TableCell dir="ltr" className="text-end">
                    {c.phone}
                  </TableCell>
                  <TableCell>{t(`customers.origins.${c.origin}`)}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[c.status]} dot>
                      {t(`customers.statuses.${c.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs">{formatDateTime(c.createdAt)}</TableCell>
                  <TableCell className="space-x-2 text-end rtl:space-x-reverse">
                    {c.status === 'pending_approval' && (
                      <Button size="sm" onClick={() => setReviewing(c)}>
                        {t('customers.approve')}
                      </Button>
                    )}
                    {c.status === 'invited' && (
                      <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => action.mutate({ id: c.id, kind: 'reinvite' })}>
                        {t('customers.reinvite')}
                      </Button>
                    )}
                    {c.status === 'active' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={action.isPending}
                        onClick={() => window.confirm(t('customers.resetConfirm', { name: c.name })) && action.mutate({ id: c.id, kind: 'reset-password' })}
                      >
                        {t('customers.resetPassword')}
                      </Button>
                    )}
                    {c.status === 'active' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={action.isPending}
                        onClick={() => window.confirm(t('customers.disableConfirm')) && action.mutate({ id: c.id, kind: 'disable' })}
                      >
                        {t('customers.disable')}
                      </Button>
                    )}
                    {c.status === 'disabled' && (
                      <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => action.mutate({ id: c.id, kind: 'enable' })}>
                        {t('customers.enable')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        onIssued={(i) => {
          setInviting(false);
          setIssued(inviteIssued(i));
        }}
      />
      <IssuedCode issued={issued} onClose={() => setIssued(null)} />
      <ApproveDialog customer={reviewing} onClose={() => setReviewing(null)} />
    </Page>
  );
}
