import { Fragment, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { Plus, RefreshCw } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { RentChargeDto, RentContractChangeDto, RentContractDto, VehicleCostKindDto, VehicleDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  toast,
} from '@erp-platform/ui';

import { FLEET } from '../../../lib/permissions';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../../../lib/money';
import { Amount, AMOUNT_CELL } from '../../../components/amount';
import { ServerDocumentList } from '../../../components/list/server-document-list';
import { SelectFilter } from '../../../components/list/select-filter';
import { SupplierPicker } from '../../purchases/lib/supplier-picker';
import { useBaseCurrency } from '../../settings/queries';
import {
  useChangeRentContract,
  useGenerateRent,
  usePostRentCharges,
  useRentContract,
  useRentContracts,
  useSaveRentContract,
  useSkipRentCharge,
  useRedoRentCharge,
  useUpdateRentCharge,
  useVehicleCostReport,
  useVehicles,
  useVoidRentCharge,
} from '../api/queries';
import { fleetError, formatKm, todayIso } from './fleet-common';
import { VoidCostDialog } from './fuel';
import { Field } from './vehicle-form-dialog';

/**
 * Light fleet, part 3a (migration 0162): a rented vehicle's rent contract (VR-) and its months (RT-, drafts for review
 * unless the contract auto-posts), the rent review list, and the cost per vehicle report.
 */

function safeMinor(text: string): string | null {
  try {
    const value = text.trim() ? decimalToMinorUnits(text.trim()) : null;
    return value && BigInt(value) > 0n ? value : null;
  } catch {
    return null;
  }
}

function ContractStatusBadge({ status }: { status: RentContractDto['status'] }) {
  const { t } = useTranslation();
  const variant = status === 'active' ? 'success' : status === 'paused' ? 'warning' : 'neutral';
  return <Badge variant={variant}>{t(`fleet.rent.status.${status}`)}</Badge>;
}

function ChargeStatusBadge({ status }: { status: RentChargeDto['status'] }) {
  const { t } = useTranslation();
  const variant = status === 'posted' ? 'success' : status === 'draft' ? 'warning' : 'neutral';
  return <Badge variant={variant}>{t(`fleet.rent.chargeStatus.${status}`)}</Badge>;
}

// ── the vehicle page's «الإيجار» tab ────────────────────────────────────────

export function VehicleRentSection({ vehicle }: { vehicle: VehicleDto }) {
  const { t } = useTranslation();
  const { data: contracts = [] } = useRentContracts({ vehicleId: vehicle.id });
  const [creating, setCreating] = useState(false);
  const open = contracts.find((c) => c.status !== 'ended') ?? null;
  const past = contracts.filter((c) => c.status === 'ended');

  if (vehicle.ownership !== 'rented') {
    return <p className="py-6 text-center text-sm text-muted-foreground">{t('fleet.rent.ownedVehicle')}</p>;
  }
  return (
    <div className="grid gap-4">
      {open ? (
        <ContractCard id={open.id} />
      ) : (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-sm text-muted-foreground">{t('fleet.rent.noContract')}</p>
            <Can permission={FLEET.manage}>
              <Button onClick={() => setCreating(true)}>
                <Plus />
                {t('fleet.rent.newContract')}
              </Button>
            </Can>
          </CardContent>
        </Card>
      )}
      {past.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('fleet.rent.pastContracts')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            {past.map((c) => (
              <ContractCard key={c.id} id={c.id} />
            ))}
          </CardContent>
        </Card>
      ) : null}
      <NewContractDialog vehicleId={vehicle.id} open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function NewContractDialog({ vehicleId, open, onClose }: { vehicleId: string; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSaveRentContract();
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [form, setForm] = useState({ startDate: todayIso(), endDate: '', amount: '', reference: '', autoPost: false, notes: '' });
  useEffect(() => {
    if (open) {
      setSupplierId(null);
      setForm({ startDate: todayIso(), endDate: '', amount: '', reference: '', autoPost: false, notes: '' });
    }
  }, [open]);
  const amount = safeMinor(form.amount);

  async function submit() {
    if (!supplierId || !amount) return;
    try {
      await save.mutateAsync({
        input: {
          vehicleId,
          supplierId,
          startDate: form.startDate,
          endDate: form.endDate || null,
          monthlyAmountMinorUnits: amount,
          autoPost: form.autoPost,
          lessorReference: form.reference.trim() || null,
          notes: form.notes.trim() || null,
        },
      });
      toast.success(t('fleet.form.saved'));
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('fleet.rent.newContract')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label={t('fleet.rent.lessor')} hint={t('fleet.rent.lessorHint')} required>
              <SupplierPicker value={supplierId} onChange={(id) => setSupplierId(id)} />
            </Field>
          </div>
          <Field label={t('fleet.rent.startDate')} hint={t('fleet.rent.startHint')} required>
            <Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
          </Field>
          <Field label={t('fleet.rent.endDate')}>
            <Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
          </Field>
          <Field label={t('fleet.rent.monthlyAmount')} required>
            <Input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </Field>
          <Field label={t('fleet.rent.reference')}>
            <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
          </Field>
          <Label className="flex items-center gap-2 text-sm font-normal sm:col-span-2">
            <Checkbox checked={form.autoPost} onCheckedChange={(c) => setForm({ ...form, autoPost: c === true })} />
            {t('fleet.rent.autoPost')}
          </Label>
          <p className="text-xs text-muted-foreground sm:col-span-2">{t('fleet.rent.autoPostHint')}</p>
          <div className="sm:col-span-2">
            <Field label={t('fleet.rent.notes')}>
              <Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Field>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={!supplierId || !amount || save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type ChangeKind = 'amount_changed' | 'paused' | 'resumed' | 'ended';

function ContractCard({ id }: { id: string }) {
  const { t } = useTranslation();
  const { data: contract } = useRentContract(id);
  const change = useChangeRentContract();
  const [changing, setChanging] = useState<ChangeKind | null>(null);
  if (!contract) return null;
  const ended = contract.status === 'ended';

  async function toggleAutoPost() {
    if (!contract) return;
    try {
      await change.mutateAsync({ id: contract.id, input: { kind: 'auto_post', autoPost: !contract.autoPost } });
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <span className="font-mono text-sm">{contract.number}</span>
          <ContractStatusBadge status={contract.status} />
          {contract.autoPost ? <Badge variant="neutral">{t('fleet.rent.autoPostOn')}</Badge> : null}
        </CardTitle>
        {!ended ? (
          <Can permission={FLEET.manage}>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setChanging('amount_changed')}>
                {t('fleet.rent.changeAmount')}
              </Button>
              {contract.status === 'active' ? (
                <Button size="sm" variant="outline" onClick={() => setChanging('paused')}>
                  {t('fleet.rent.pause')}
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setChanging('resumed')}>
                  {t('fleet.rent.resume')}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={toggleAutoPost} disabled={change.isPending}>
                {contract.autoPost ? t('fleet.rent.autoPostTurnOff') : t('fleet.rent.autoPostTurnOn')}
              </Button>
              <Button size="sm" variant="destructive" onClick={() => setChanging('ended')}>
                {t('fleet.rent.end')}
              </Button>
            </div>
          </Can>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          <Info label={t('fleet.rent.lessor')} value={contract.supplierName} />
          <Info label={t('fleet.rent.monthlyAmount')} value={<Amount value={contract.monthlyAmount.amountMinorUnits} currency={contract.monthlyAmount.currency} />} />
          <Info label={t('fleet.rent.nextDue')} value={contract.nextDueDate ?? '—'} />
          <Info label={t('fleet.rent.startDate')} value={contract.startDate} />
          <Info label={t('fleet.rent.endDate')} value={contract.endDate ?? '—'} />
          <Info label={t('fleet.rent.returnDate')} value={contract.returnDate ?? '—'} />
          <Info label={t('fleet.rent.reference')} value={contract.lessorReference ?? '—'} />
          <Info label={t('fleet.rent.category')} value={contract.categoryName ?? t('fleet.rent.categoryDefault')} />
        </dl>
        <ChargesTable charges={contract.charges ?? []} />
        {contract.events && contract.events.length > 0 ? (
          <div>
            <p className="mb-1 text-sm font-medium">{t('fleet.rent.history')}</p>
            <ul className="grid gap-1 text-sm text-muted-foreground">
              {contract.events.map((e) => (
                <li key={e.id}>
                  {e.effectiveDate} — {t(`fleet.rent.events.${e.kind}`)}
                  {e.amountMinorUnits ? (
                    <>
                      {' '}
                      (<Amount value={e.amountMinorUnits} currency={contract.monthlyAmount.currency} />)
                    </>
                  ) : null}
                  {e.notes ? ` — ${e.notes}` : ''}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
      <ChangeDialog contract={contract} kind={changing} onClose={() => setChanging(null)} />
    </Card>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function ChangeDialog({ contract, kind, onClose }: { contract: RentContractDto; kind: ChangeKind | null; onClose: () => void }) {
  const { t } = useTranslation();
  const change = useChangeRentContract();
  const [date, setDate] = useState(todayIso());
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  useEffect(() => {
    if (kind) {
      setDate(todayIso());
      setAmount(minorUnitsToDecimalString(contract.monthlyAmount.amountMinorUnits));
      setNotes('');
    }
  }, [kind, contract.monthlyAmount.amountMinorUnits]);
  const minor = safeMinor(amount);

  async function submit() {
    if (!kind) return;
    const base = { effectiveDate: date, notes: notes.trim() || null };
    const input: RentContractChangeDto = kind === 'amount_changed' ? { kind, ...base, amountMinorUnits: minor ?? '0' } : { kind, ...base };
    try {
      await change.mutateAsync({ id: contract.id, input });
      toast.success(t('fleet.form.saved'));
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={kind !== null} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{kind ? t(`fleet.rent.changeTitle.${kind}`, { number: contract.number }) : ''}</DialogTitle>
        </DialogHeader>
        {kind ? <p className="text-sm text-muted-foreground">{t(`fleet.rent.changeHint.${kind}`)}</p> : null}
        <Field label={kind === 'ended' ? t('fleet.rent.returnDate') : t('fleet.rent.effectiveDate')} required>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {kind === 'amount_changed' ? (
          <Field label={t('fleet.rent.newAmount')} required>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        ) : null}
        <Field label={t('fleet.rent.notes')}>
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={!date || (kind === 'amount_changed' && !minor) || change.isPending} variant={kind === 'ended' ? 'destructive' : 'default'}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── months ──────────────────────────────────────────────────────────────────

/** A month's actions (edit / skip / post a draft, void a posted one) and their dialogs, for both month lists. */
function useChargeActions() {
  const { t } = useTranslation();
  const post = usePostRentCharges();
  const skip = useSkipRentCharge();
  const voidCharge = useVoidRentCharge();
  const redo = useRedoRentCharge();
  const [editing, setEditing] = useState<RentChargeDto | null>(null);
  const [voiding, setVoiding] = useState<RentChargeDto | null>(null);

  async function postIds(ids: string[]): Promise<boolean> {
    if (ids.length === 0) return false;
    try {
      await post.mutateAsync(ids);
      toast.success(t('fleet.rent.postedToast', { count: ids.length }));
      return true;
    } catch (err) {
      fleetError(err, t('common.error'));
      return false;
    }
  }

  async function skipOne(id: string) {
    try {
      await skip.mutateAsync({ id });
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  /** W8: a voided / skipped month made again, as a new draft to review. */
  async function redoOne(id: string) {
    try {
      const made = await redo.mutateAsync(id);
      toast.success(t('fleet.rent.redoneToast', { number: made.number }));
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const actions = (c: RentChargeDto) => (
    <Can permission={FLEET.servicesManage}>
      <div className="flex justify-end gap-1">
        {c.status === 'draft' ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setEditing(c)}>
              {t('common.edit')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void skipOne(c.id)} disabled={skip.isPending}>
              {t('fleet.rent.skip')}
            </Button>
            <Button size="sm" onClick={() => void postIds([c.id])} disabled={post.isPending}>
              {t('fleet.rent.post')}
            </Button>
          </>
        ) : null}
        {c.status === 'posted' ? (
          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setVoiding(c)}>
            {t('fleet.services.void')}
          </Button>
        ) : null}
        {(c.status === 'voided' || c.status === 'skipped') && !c.replacedByNumber ? (
          <Button size="sm" variant="outline" onClick={() => void redoOne(c.id)} disabled={redo.isPending}>
            {t('fleet.rent.redo')}
          </Button>
        ) : null}
      </div>
    </Can>
  );

  const dialogs = (
    <>
      <EditChargeDialog charge={editing} onClose={() => setEditing(null)} />
      <VoidCostDialog
        open={voiding !== null}
        title={t('fleet.rent.voidTitle', { number: voiding?.number ?? '' })}
        pending={voidCharge.isPending}
        onSubmit={async (input) => {
          if (voiding) await voidCharge.mutateAsync({ id: voiding.id, ...input });
        }}
        onClose={() => setVoiding(null)}
      />
    </>
  );

  return { postIds, posting: post.isPending, actions, dialogs };
}

/** W8: which month this one replaces, or which month was made again for it. */
function ChargeLinks({ charge }: { charge: RentChargeDto }) {
  const { t } = useTranslation();
  return (
    <>
      {charge.replacesNumber ? (
        <span className="block text-xs text-muted-foreground">{t('fleet.rent.replaces', { number: charge.replacesNumber })}</span>
      ) : null}
      {charge.replacedByNumber ? (
        <span className="block text-xs text-muted-foreground">{t('fleet.rent.replacedBy', { number: charge.replacedByNumber })}</span>
      ) : null}
    </>
  );
}

/** A contract's months (its detail card). */
function ChargesTable({ charges }: { charges: RentChargeDto[] }) {
  const { t } = useTranslation();
  const { actions, dialogs } = useChargeActions();

  if (charges.length === 0) return <p className="py-4 text-center text-sm text-muted-foreground">{t('fleet.rent.noMonths')}</p>;
  return (
    <div className="grid gap-2">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('fleet.rent.month')}</TableHead>
            <TableHead>{t('fleet.bills.number')}</TableHead>
            <TableHead>{t('fleet.rent.amount')}</TableHead>
            <TableHead>{t('fleet.rent.state')}</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {charges.map((c) => (
            <TableRow key={c.id} className={c.status === 'voided' || c.status === 'skipped' ? 'text-muted-foreground' : ''}>
              <TableCell className="whitespace-nowrap">{c.dueDate}</TableCell>
              <TableCell className="font-mono text-xs">{c.number}</TableCell>
              <TableCell className={c.status === 'voided' ? 'line-through' : ''}>
                <Amount value={c.amount.amountMinorUnits} currency={c.amount.currency} />
                {c.notes ? <span className="block text-xs text-muted-foreground">{c.notes}</span> : null}
              </TableCell>
              <TableCell>
                <ChargeStatusBadge status={c.status} />
                {c.voidReason ? <span className="block text-xs text-muted-foreground">{c.voidReason}</span> : null}
                <ChargeLinks charge={c} />
              </TableCell>
              <TableCell>{actions(c)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {dialogs}
    </div>
  );
}

function EditChargeDialog({ charge, onClose }: { charge: RentChargeDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const update = useUpdateRentCharge();
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  useEffect(() => {
    if (charge) {
      setAmount(minorUnitsToDecimalString(charge.amount.amountMinorUnits));
      setNotes(charge.notes ?? '');
    }
  }, [charge]);
  const minor = safeMinor(amount);

  async function submit() {
    if (!charge || !minor) return;
    try {
      await update.mutateAsync({ id: charge.id, input: { amountMinorUnits: minor, notes: notes.trim() || null } });
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <Dialog open={charge !== null} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fleet.rent.editMonth', { month: charge?.dueDate ?? '' })}</DialogTitle>
        </DialogHeader>
        <Field label={t('fleet.rent.amount')} hint={t('fleet.rent.editHint')} required>
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label={t('fleet.rent.notes')}>
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={!minor || update.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── /fleet/rent ─────────────────────────────────────────────────────────────

type ChargeTab = 'draft' | 'posted' | 'voided' | 'skipped' | 'all';
const CHARGE_TABS: readonly ChargeTab[] = ['draft', 'posted', 'voided', 'skipped', 'all'];
const chargeTabQuery = (tab: ChargeTab) => (tab === 'all' ? {} : { status: tab });
type ContractTab = 'all' | 'active' | 'paused' | 'ended';
const CONTRACT_TABS: readonly ContractTab[] = ['all', 'active', 'paused', 'ended'];
const VEHICLE_FILTER_KEYS = ['vehicle'] as const;
const vehicleQuery = (params: URLSearchParams) => ({ vehicleId: params.get('vehicle') ?? undefined });

function useVehicleFilter() {
  const { t } = useTranslation();
  const { data: vehicles = [] } = useVehicles({ includeRetired: true });
  const options = useMemo(() => vehicles.filter((v) => v.ownership === 'rented').map((v) => ({ id: v.id, name: `${v.plateNumber} · ${v.code}` })), [vehicles]);
  return ({ params, update }: { params: URLSearchParams; update: (changes: Record<string, string | null>) => void }) => (
    <SelectFilter
      value={params.get('vehicle')}
      onChange={(vehicle) => update({ vehicle })}
      options={options}
      allLabel={t('fleet.allVehicles')}
      label={t('fleet.vehicle')}
      className="w-52"
    />
  );
}

/**
 * Every rent month, server-paged (gap #59), latest due first: opens on the drafts waiting for review (tick and post
 * them together), tabs posted / voided / skipped / all with counts, vehicle, lessor, due date and branch filters,
 * search, totals of the rent (voided and skipped months count 0), Excel export.
 */
function RentChargesList() {
  const { t } = useTranslation();
  const { postIds, posting, actions, dialogs } = useChargeActions();
  const [selected, setSelected] = useState<string[]>([]);
  const vehicleFilter = useVehicleFilter();

  const columns = useMemo<ColumnDef<RentChargeDto>[]>(
    () => [
      {
        id: 'select',
        header: ({ table }) => {
          const drafts = table
            .getRowModel()
            .rows.map((r) => r.original)
            .filter((c) => c.status === 'draft');
          if (drafts.length === 0) return null;
          const all = drafts.every((d) => selected.includes(d.id));
          return (
            <Checkbox
              aria-label={t('fleet.rent.selectAll')}
              checked={all}
              onCheckedChange={(c) =>
                setSelected(c === true ? [...new Set([...selected, ...drafts.map((d) => d.id)])] : selected.filter((id) => !drafts.some((d) => d.id === id)))
              }
            />
          );
        },
        cell: ({ row }) =>
          row.original.status === 'draft' ? (
            <Checkbox
              checked={selected.includes(row.original.id)}
              onCheckedChange={(v) => setSelected(v === true ? [...selected, row.original.id] : selected.filter((x) => x !== row.original.id))}
            />
          ) : null,
      },
      { id: 'month', header: t('fleet.rent.month'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.dueDate}</span> },
      { id: 'number', header: t('fleet.bills.number'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.number}</span> },
      {
        id: 'vehicle',
        header: t('fleet.vehicle'),
        cell: ({ row }) => (
          <Link className="text-primary hover:underline" to={`/fleet/vehicles/${row.original.vehicleId}`} onClick={(e) => e.stopPropagation()}>
            {row.original.vehiclePlate}
          </Link>
        ),
      },
      { id: 'lessor', header: t('fleet.rent.lessor'), cell: ({ row }) => row.original.supplierName },
      {
        id: 'amount',
        header: () => <div className={AMOUNT_CELL}>{t('fleet.rent.amount')}</div>,
        cell: ({ row }) => (
          <div className={`${AMOUNT_CELL} ${row.original.status === 'voided' || row.original.status === 'skipped' ? 'text-muted-foreground line-through' : ''}`}>
            <Amount value={row.original.amount.amountMinorUnits} currency={row.original.amount.currency} />
            {row.original.notes ? <span className="block text-xs text-muted-foreground">{row.original.notes}</span> : null}
          </div>
        ),
      },
      {
        id: 'state',
        header: t('fleet.rent.state'),
        cell: ({ row }) => (
          <>
            <ChargeStatusBadge status={row.original.status} />
            {row.original.voidReason ? <span className="block text-xs text-muted-foreground">{row.original.voidReason}</span> : null}
            <ChargeLinks charge={row.original} />
          </>
        ),
      },
      { id: 'actions', header: '', cell: ({ row }) => actions(row.original) },
    ],
    [t, selected, actions],
  );

  return (
    <div className="grid gap-3">
      {selected.length > 0 ? (
        <Can permission={FLEET.servicesManage}>
          <div className="flex justify-end">
            <Button size="sm" onClick={() => void postIds(selected).then((ok) => ok && setSelected([]))} disabled={posting}>
              {t('fleet.rent.postSelected', { count: selected.length })}
            </Button>
          </div>
        </Can>
      ) : null}
      <ServerDocumentList<RentChargeDto, ChargeTab>
        embedded
        title={t('fleet.rent.review')}
        path="/vehicle-rent-charges"
        queryKey={['fleet', 'rent-charges']}
        tabs={CHARGE_TABS}
        tabLabel={(tab) => t(`fleet.rent.chargeTabs.${tab}`)}
        tabQuery={chargeTabQuery}
        partyKey="supplierId"
        extraFilterKeys={VEHICLE_FILTER_KEYS}
        extraQuery={vehicleQuery}
        toolbarExtra={vehicleFilter}
        branchColumn={false}
        columns={columns}
        searchPlaceholder={t('fleet.rent.searchMonths')}
        totals={{ count: (count) => t('fleet.rent.monthsCount', { count }) }}
        exportSpec={{
          fileName: 'vehicle-rent-months',
          header: [t('fleet.rent.month'), t('fleet.bills.number'), t('fleet.vehicle'), t('fleet.rent.lessor'), t('fleet.rent.amount'), t('fleet.rent.state')],
          row: (c) => [c.dueDate, c.number, c.vehiclePlate, c.supplierName, Number(minorUnitsToDecimalString(c.amount.amountMinorUnits)), t(`fleet.rent.chargeStatus.${c.status}`)],
        }}
      />
      {dialogs}
    </div>
  );
}

/** Every rent contract, server-paged (gap #59): tabs running / paused / ended, vehicle, lessor, start date, search. */
function RentContractsList() {
  const { t } = useTranslation();
  const vehicleFilter = useVehicleFilter();
  const columns = useMemo<ColumnDef<RentContractDto>[]>(
    () => [
      { id: 'number', header: t('fleet.bills.number'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.number}</span> },
      {
        id: 'vehicle',
        header: t('fleet.vehicle'),
        cell: ({ row }) => (
          <Link className="text-primary hover:underline" to={`/fleet/vehicles/${row.original.vehicleId}`} onClick={(e) => e.stopPropagation()}>
            {row.original.vehiclePlate}
          </Link>
        ),
      },
      { id: 'lessor', header: t('fleet.rent.lessor'), cell: ({ row }) => row.original.supplierName },
      { id: 'start', header: t('fleet.rent.startDate'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.startDate}</span> },
      {
        id: 'amount',
        header: () => <div className={AMOUNT_CELL}>{t('fleet.rent.monthlyAmount')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.monthlyAmount.amountMinorUnits} currency={row.original.monthlyAmount.currency} />
          </div>
        ),
      },
      { id: 'next', header: t('fleet.rent.nextDue'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.nextDueDate ?? '—'}</span> },
      { id: 'state', header: t('fleet.rent.state'), cell: ({ row }) => <ContractStatusBadge status={row.original.status} /> },
    ],
    [t],
  );

  return (
    <ServerDocumentList<RentContractDto, ContractTab>
      embedded
      title={t('fleet.rent.contracts')}
      path="/vehicle-rent-contracts"
      queryKey={['fleet', 'rent-contracts']}
      tabs={CONTRACT_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('fleet.rent.chargeTabs.all') : t(`fleet.rent.status.${tab}`))}
      partyKey="supplierId"
      extraFilterKeys={VEHICLE_FILTER_KEYS}
      extraQuery={vehicleQuery}
      toolbarExtra={vehicleFilter}
      branchColumn={false}
      columns={columns}
      searchPlaceholder={t('fleet.rent.searchContracts')}
      exportSpec={{
        fileName: 'vehicle-rent-contracts',
        header: [t('fleet.bills.number'), t('fleet.vehicle'), t('fleet.rent.lessor'), t('fleet.rent.startDate'), t('fleet.rent.monthlyAmount'), t('fleet.rent.nextDue'), t('fleet.rent.state')],
        row: (c) => [
          c.number,
          c.vehiclePlate,
          c.supplierName,
          c.startDate,
          Number(minorUnitsToDecimalString(c.monthlyAmount.amountMinorUnits)),
          c.nextDueDate ?? '',
          t(`fleet.rent.status.${c.status}`),
        ],
      }}
    />
  );
}

/**
 * /fleet/rent — the rent months (opening on the drafts waiting for review) and every rent contract. Which list is
 * open lives in the URL (`?view=contracts`); switching clears the other list's filters.
 */
export function RentPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'contracts' ? 'contracts' : 'months';
  const generate = useGenerateRent();

  async function runNow() {
    try {
      const result = await generate.mutateAsync();
      toast.success(t('fleet.rent.generated', { made: result.made, posted: result.posted }));
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <div className="grid gap-4">
      <PageHeader
        title={t('fleet.rent.title')}
        description={t('fleet.rent.subtitle')}
        actions={
          <Can permission={[FLEET.manage, FLEET.servicesManage]}>
            <Button variant="outline" onClick={runNow} disabled={generate.isPending}>
              <RefreshCw />
              {t('fleet.rent.generateNow')}
            </Button>
          </Can>
        }
      />
      <Tabs value={view} onValueChange={(v) => setParams(v === 'contracts' ? { view: 'contracts' } : {}, { replace: true })}>
        <TabsList>
          <TabsTrigger value="months">{t('fleet.rent.months')}</TabsTrigger>
          <TabsTrigger value="contracts">{t('fleet.rent.contracts')}</TabsTrigger>
        </TabsList>
        <TabsContent value="months">
          <Card>
            <CardContent className="p-4">
              <RentChargesList />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="contracts">
          <Card>
            <CardContent className="p-4">
              <RentContractsList />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── /fleet/costs ────────────────────────────────────────────────────────────

const COST_KINDS: VehicleCostKindDto[] = ['fuel', 'maintenance', 'licence', 'rent', 'depreciation', 'other'];

function firstOfYear(): string {
  return `${new Date().getFullYear()}-01-01`;
}

/** /fleet/costs — cost per vehicle and per km over a period, read from the ledger by each vehicle's cost centre. */
export function VehicleCostsPage() {
  const { t } = useTranslation();
  const currency = useBaseCurrency();
  const [from, setFrom] = useState(firstOfYear());
  const [to, setTo] = useState(todayIso());
  const [openRow, setOpenRow] = useState<string | null>(null);
  const { data: report, error } = useVehicleCostReport({ from, to });

  return (
    <div className="grid gap-4">
      <PageHeader title={t('fleet.costReport.title')} description={t('fleet.costReport.subtitle')} />
      <Card>
        <CardContent className="grid gap-3 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field label={t('fleet.costReport.from')}>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label={t('fleet.costReport.to')}>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : t('common.error')}</p> : null}
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('fleet.vehicle')}</TableHead>
                  {COST_KINDS.map((k) => (
                    <TableHead key={k}>{t(`fleet.costReport.kinds.${k}`)}</TableHead>
                  ))}
                  <TableHead>{t('fleet.costReport.total')}</TableHead>
                  <TableHead>{t('fleet.costReport.km')}</TableHead>
                  <TableHead>{t('fleet.costReport.perKm')}</TableHead>
                  <TableHead>{t('fleet.costReport.per100')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(report?.rows ?? []).map((r) => (
                  <Fragment key={r.vehicleId}>
                    <TableRow className="cursor-pointer" onClick={() => setOpenRow(openRow === r.vehicleId ? null : r.vehicleId)}>
                      <TableCell>
                        <Link className="text-primary hover:underline" to={`/fleet/vehicles/${r.vehicleId}`} onClick={(e) => e.stopPropagation()}>
                          {r.vehiclePlate}
                        </Link>
                        <span className="block text-xs text-muted-foreground">{t(`fleet.ownership.${r.ownership}`)}</span>
                      </TableCell>
                      {COST_KINDS.map((k) => (
                        <TableCell key={k}>
                          <Amount value={r.costs[k] ?? '0'} currency={currency} />
                          {k === 'fuel' && BigInt(r.unbilledFuelMinorUnits ?? '0') > 0n ? (
                            <span className="block text-xs text-warning" title={t('fleet.costReport.unbilledFuelHint')}>
                              {t('fleet.costReport.unbilledFuel')} <Amount value={r.unbilledFuelMinorUnits} currency={currency} />
                            </span>
                          ) : null}
                        </TableCell>
                      ))}
                      <TableCell className="font-medium">
                        <Amount value={r.totalMinorUnits} currency={currency} />
                      </TableCell>
                      <TableCell className="tabular-nums">{formatKm(r.km)}</TableCell>
                      <TableCell>{r.costPerKmMinorUnits ? <Amount value={r.costPerKmMinorUnits} currency={currency} /> : '—'}</TableCell>
                      <TableCell className="tabular-nums">{r.litersPer100Km ?? '—'}</TableCell>
                    </TableRow>
                    {openRow === r.vehicleId
                      ? r.accounts.map((a) => (
                          <TableRow key={`${r.vehicleId}-${a.accountId}`} className="bg-muted/40 text-xs">
                            <TableCell colSpan={2}>
                              {a.accountCode} — {a.accountName}
                            </TableCell>
                            <TableCell colSpan={5}>{t(`fleet.costReport.kinds.${a.kind}`)}</TableCell>
                            <TableCell colSpan={5}>
                              <Amount value={a.amountMinorUnits} currency={currency} />
                            </TableCell>
                          </TableRow>
                        ))
                      : null}
                  </Fragment>
                ))}
                {report ? (
                  <TableRow className="font-medium">
                    <TableCell>{t('fleet.costReport.total')}</TableCell>
                    {COST_KINDS.map((k) => (
                      <TableCell key={k}>
                        <Amount value={report.totals[k] ?? '0'} currency={currency} />
                      </TableCell>
                    ))}
                    <TableCell>
                      <Amount value={report.totalMinorUnits} currency={currency} />
                    </TableCell>
                    <TableCell colSpan={3} />
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
