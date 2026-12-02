import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftRight, Ban, MinusCircle, PlusCircle, Printer } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { TreasuryVoucherDto, TreasuryVoucherKindDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  toast,
} from '@erp-platform/ui';

import {
  useCancelTreasuryVoucher,
  useCreateTreasuryVoucher,
  useTreasuryCategories,
  useTreasuryLookup,
  useTreasuryTransferTargets,
} from '../api/queries';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../../../lib/money';
import { Amount, AMOUNT_CELL } from '../../../components/amount';
import { ServerDocumentList } from '../../../components/list/server-document-list';
import { SelectFilter } from '../../../components/list/select-filter';
import { ApiError } from '../../../lib/api-client';
import { openPrint } from '../../../components/printing/print-button';
import { useBranches } from '../../settings/queries';
import { useActiveCostCenters } from '../../accounting/hooks/use-active-cost-centers';

const NO_COST_CENTER = '__none__';
const KIND_ICONS = { expense: MinusCircle, income: PlusCircle, transfer: ArrowLeftRight } as const;

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type VoucherTab = 'all' | TreasuryVoucherKindDto | 'cancelled';
const VOUCHER_TABS: readonly VoucherTab[] = ['all', 'expense', 'income', 'transfer', 'cancelled'];
const VOUCHER_FILTER_KEYS = ['treasury', 'item'] as const;

/**
 * سندات الخزينة — expenses, other income and transfers; record, print, cancel. Server-paged (gap #59, replaces the
 * old silent 1,000-voucher cap): tabs per kind (posted) and cancelled, with counts; treasury, item, date and branch
 * filters; search by number / counterparty / description / reference; totals of the whole result; Excel export.
 */
export function TreasuryVouchersPage() {
  const { t } = useTranslation();
  const { data: treasuries } = useTreasuryLookup();
  const { data: categories } = useTreasuryCategories();
  // Gap #102: a transfer sent into one of my treasuries from a treasury I can't use (another branch's) is incoming.
  const mine = useMemo(() => new Set((treasuries ?? []).filter((x) => x.canDeposit || x.canWithdraw).map((x) => x.id)), [treasuries]);
  const [creating, setCreating] = useState<TreasuryVoucherKindDto | null>(null);
  const [cancelling, setCancelling] = useState<TreasuryVoucherDto | null>(null);

  const columns = useMemo<ColumnDef<TreasuryVoucherDto>[]>(() => {
    const isIncoming = (v: TreasuryVoucherDto) => v.kind === 'transfer' && !mine.has(v.treasuryId) && Boolean(v.toTreasuryId && mine.has(v.toTreasuryId));
    return [
      { id: 'number', header: t('treasury.vouchers.number'), cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.voucherNumber}</span> },
      { id: 'date', header: t('statements.columns.date'), cell: ({ row }) => <span className="tabular-nums">{row.original.voucherDate}</span> },
      {
        id: 'kind',
        header: t('treasury.vouchers.kind'),
        cell: ({ row }) => {
          const v = row.original;
          return (
            <span className="flex flex-wrap gap-1">
              <Badge variant={v.kind === 'expense' ? 'danger' : v.kind === 'income' ? 'success' : 'info'}>{t(`treasury.vouchers.kinds.${v.kind}`)}</Badge>
              {isIncoming(v) ? <Badge variant="success">{t('treasury.vouchers.incoming')}</Badge> : null}
              {v.status === 'cancelled' ? <Badge variant="neutral">{t('treasury.vouchers.cancelled')}</Badge> : null}
            </span>
          );
        },
      },
      { id: 'treasury', header: t('treasury.select.label'), cell: ({ row }) => row.original.treasuryName },
      {
        id: 'item',
        header: t('treasury.vouchers.itemOrTarget'),
        cell: ({ row }) => (row.original.kind === 'transfer' ? `← ${row.original.toTreasuryName ?? ''}` : row.original.categoryName),
      },
      {
        id: 'counterparty',
        header: t('treasury.vouchers.counterparty'),
        cell: ({ row }) => (
          <span>
            {row.original.counterparty ?? ''}
            {row.original.description ? <span className="block text-xs text-muted-foreground">{row.original.description}</span> : null}
          </span>
        ),
      },
      {
        id: 'amount',
        header: () => <div className={AMOUNT_CELL}>{t('treasury.vouchers.amount')}</div>,
        cell: ({ row }) => (
          <div className={`${AMOUNT_CELL} font-semibold ${row.original.status === 'cancelled' ? 'text-muted-foreground line-through' : ''}`}>
            <Amount value={row.original.amount.amountMinorUnits} currency={row.original.amount.currency} />
          </div>
        ),
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => {
          const v = row.original;
          return (
            <div className="whitespace-nowrap text-end">
              <Button variant="ghost" size="icon" title={t('printing.print')} onClick={() => openPrint('treasury_voucher', v.id)}>
                <Printer className="h-4 w-4" />
              </Button>
              {v.status === 'posted' && !isIncoming(v) ? (
                <Can permission="treasury.vouchers.manage">
                  <Button variant="ghost" size="icon" title={t('treasury.vouchers.cancel')} onClick={() => setCancelling(v)}>
                    <Ban className="h-4 w-4" />
                  </Button>
                </Can>
              ) : null}
            </div>
          );
        },
      },
    ];
  }, [t, mine]);

  const newButtons = (
    <Can permission="treasury.vouchers.manage">
      {(['expense', 'income', 'transfer'] as const).map((k) => {
        const Icon = KIND_ICONS[k];
        return (
          <Button key={k} variant={k === 'expense' ? 'default' : 'outline'} onClick={() => setCreating(k)}>
            <Icon />
            {t(`treasury.vouchers.new.${k}`)}
          </Button>
        );
      })}
    </Can>
  );

  return (
    <>
      <ServerDocumentList<TreasuryVoucherDto, VoucherTab>
        title={t('treasury.vouchers.title')}
        description={t('treasury.vouchers.subtitle')}
        headerActions={newButtons}
        path="/treasury-vouchers"
        queryKey={['treasury', 'vouchers']}
        tabs={VOUCHER_TABS}
        tabLabel={(tab) =>
          tab === 'all' ? t('common.all') : tab === 'cancelled' ? t('treasury.vouchers.cancelled') : t(`treasury.vouchers.kinds.${tab}`)
        }
        extraFilterKeys={VOUCHER_FILTER_KEYS}
        extraQuery={(params) => ({ treasuryId: params.get('treasury') ?? undefined, categoryId: params.get('item') ?? undefined })}
        toolbarExtra={({ params, update }) => (
          <>
            <SelectFilter
              value={params.get('treasury')}
              onChange={(treasury) => update({ treasury })}
              options={treasuries ?? []}
              allLabel={t('treasury.allTreasuries')}
              label={t('treasury.select.label')}
              className="w-52"
            />
            <SelectFilter
              value={params.get('item')}
              onChange={(item) => update({ item })}
              options={categories ?? []}
              allLabel={t('treasury.vouchers.allItems')}
              label={t('treasury.vouchers.item')}
              className="w-52"
            />
          </>
        )}
        columns={columns}
        branchColumnAt={4}
        searchPlaceholder={t('treasury.vouchers.search')}
        totals={{ count: (count) => t('list.count', { count }) }}
        exportSpec={{
          fileName: 'treasury-vouchers',
          header: [
            t('treasury.vouchers.number'),
            t('statements.columns.date'),
            t('treasury.vouchers.kind'),
            t('treasury.select.label'),
            t('treasury.vouchers.itemOrTarget'),
            t('treasury.vouchers.counterparty'),
            t('documents.notes'),
            t('treasury.vouchers.amount'),
            t('common.status'),
          ],
          row: (v) => [
            v.voucherNumber,
            v.voucherDate,
            t(`treasury.vouchers.kinds.${v.kind}`),
            v.treasuryName,
            v.kind === 'transfer' ? (v.toTreasuryName ?? '') : (v.categoryName ?? ''),
            v.counterparty ?? '',
            v.description ?? '',
            Number(minorUnitsToDecimalString(v.amount.amountMinorUnits)),
            v.status === 'cancelled' ? t('treasury.vouchers.cancelled') : '',
          ],
        }}
      />

      <VoucherDialog kind={creating} onClose={() => setCreating(null)} />
      <CancelDialog voucher={cancelling} onClose={() => setCancelling(null)} />
    </>
  );
}

function VoucherDialog({ kind, onClose }: { kind: TreasuryVoucherKindDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { data: lookup } = useTreasuryLookup();
  // Gap #104: income comes into a treasury the user may deposit into; an expense / transfer leaves one they may withdraw from.
  const treasuries = useMemo(
    () => (lookup ?? []).filter((x) => (kind === 'income' ? x.canDeposit : x.canWithdraw)),
    [lookup, kind],
  );
  const { data: transferTargets } = useTreasuryTransferTargets(kind === 'transfer');
  const { data: categories } = useTreasuryCategories(kind === 'expense' || kind === 'income' ? kind : undefined);
  const create = useCreateTreasuryVoucher();
  const [date, setDate] = useState(today());
  const [treasuryId, setTreasuryId] = useState('');
  const [toTreasuryId, setToTreasuryId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [branchId, setBranchId] = useState('');
  const { data: branches = [] } = useBranches();
  // Migration 0138: optional cost centre (empty = the custody's own, or none).
  const [costCenterId, setCostCenterId] = useState('');
  const costCenters = useActiveCostCenters();
  const [amount, setAmount] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');

  useEffect(() => {
    if (!kind) return;
    setDate(today());
    setTreasuryId(
      treasuries.find((x) => x.isMyDefault)?.id ?? treasuries.find((x) => x.kind === 'cash' && x.isDefault)?.id ?? treasuries[0]?.id ?? '',
    );
    setToTreasuryId('');
    setCategoryId('');
    setCostCenterId('');
    setAmount('');
    setCounterparty('');
    setDescription('');
    setReference('');
  }, [kind, treasuries]);

  const source = treasuries.find((x) => x.id === treasuryId);
  // Any treasury of the company, another branch's (HQ's safe) included — gap #102.
  const targets = useMemo(
    () => (transferTargets ?? []).filter((x) => x.id !== treasuryId && x.currency === source?.currency),
    [transferTargets, treasuryId, source],
  );
  const activeCategories = (categories ?? []).filter((c) => c.isActive && c.kind === kind);

  async function submit(printAfter: boolean) {
    if (!kind) return;
    let minor: string;
    try {
      minor = decimalToMinorUnits(amount);
      if (!/^[1-9]\d*$/.test(minor)) throw new Error('not positive');
    } catch {
      toast.error(t('treasury.form.invalidAmount'));
      return;
    }
    try {
      const voucher = await create.mutateAsync({
        kind,
        voucherDate: date,
        treasuryId,
        toTreasuryId: kind === 'transfer' ? toTreasuryId : null,
        categoryId: kind === 'transfer' ? null : categoryId,
        branchId: kind === 'transfer' ? null : branchId || null,
        ...(kind !== 'transfer' && costCenterId ? { costCenterId } : {}),
        amountMinorUnits: minor,
        counterparty: counterparty.trim() || null,
        description: description.trim() || null,
        reference: reference.trim() || null,
      });
      toast.success(t('treasury.vouchers.saved', { number: voucher.voucherNumber }));
      if (printAfter) openPrint('treasury_voucher', voucher.id);
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  const ready = Boolean(treasuryId && date && amount && (kind === 'transfer' ? toTreasuryId : categoryId));

  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{kind ? t(`treasury.vouchers.new.${kind}`) : ''}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label>{t('statements.columns.date')}</Label>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label>
                {t('treasury.vouchers.amount')} {source ? `(${source.currency})` : ''}
              </Label>
              <Input inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" autoFocus />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label>{kind === 'income' ? t('treasury.vouchers.into') : t('treasury.vouchers.from')}</Label>
            <Select value={treasuryId} onValueChange={setTreasuryId}>
              <SelectTrigger>
                <SelectValue placeholder={t('treasury.select.placeholder')} />
              </SelectTrigger>
              <SelectContent>
                {treasuries.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.name} — {t(`treasury.kinds.${x.kind}`)} ({x.currency})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {kind === 'transfer' ? (
            <div className="grid gap-1.5">
              <Label>{t('treasury.vouchers.to')}</Label>
              <Select value={toTreasuryId} onValueChange={setToTreasuryId}>
                <SelectTrigger>
                  <SelectValue placeholder={t('treasury.select.placeholder')} />
                </SelectTrigger>
                <SelectContent>
                  {targets.map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name} — {t(`treasury.kinds.${x.kind}`)} · {x.branchName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label>{t('treasury.vouchers.item')}</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger>
                  <SelectValue placeholder={t('treasury.vouchers.chooseItem')} />
                </SelectTrigger>
                <SelectContent>
                  {activeCategories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {kind !== 'transfer' && branches.length > 1 ? (
            <div className="grid gap-1.5">
              <Label>{t('branches.voucherFor')}</Label>
              <Select value={branchId || (source?.branchId ?? '')} onValueChange={setBranchId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {branches.map((branch) => (
                    <SelectItem key={branch.id} value={branch.id}>
                      {branch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {kind !== 'transfer' && costCenters.length > 0 ? (
            <div className="grid gap-1.5">
              <Label>{t('treasury.vouchers.costCenter')}</Label>
              <Select value={costCenterId || NO_COST_CENTER} onValueChange={(value) => setCostCenterId(value === NO_COST_CENTER ? '' : value)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_COST_CENTER}>{t('treasury.vouchers.costCenterNone')}</SelectItem>
                  {costCenters.map((center) => (
                    <SelectItem key={center.id} value={center.id}>
                      {center.code} — {center.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {kind !== 'transfer' ? (
            <div className="grid gap-1.5">
              <Label>{kind === 'expense' ? t('treasury.vouchers.paidTo') : t('treasury.vouchers.receivedFrom')}</Label>
              <Input value={counterparty} onChange={(e) => setCounterparty(e.target.value)} />
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label>{t('treasury.notes')}</Label>
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>{t('treasury.vouchers.reference')}</Label>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button variant="secondary" onClick={() => submit(true)} disabled={!ready || create.isPending}>
              <Printer />
              {t('treasury.vouchers.saveAndPrint')}
            </Button>
            <Button onClick={() => submit(false)} disabled={!ready || create.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CancelDialog({ voucher, onClose }: { voucher: TreasuryVoucherDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const cancel = useCancelTreasuryVoucher();
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [voucher]);

  async function submit() {
    if (!voucher) return;
    try {
      await cancel.mutateAsync({ id: voucher.id, input: { reason: reason.trim() } });
      toast.success(t('treasury.vouchers.cancelledToast'));
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  return (
    <Dialog open={voucher !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t('treasury.vouchers.cancel')} {voucher?.voucherNumber}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <p className="text-sm text-muted-foreground">{t('treasury.vouchers.cancelHint')}</p>
          <div className="grid gap-1.5">
            <Label>{t('treasury.vouchers.cancelReason')}</Label>
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" onClick={submit} disabled={!reason.trim() || cancel.isPending}>
              {t('treasury.vouchers.confirmCancel')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
