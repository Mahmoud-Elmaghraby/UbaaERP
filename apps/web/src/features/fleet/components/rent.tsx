import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Plus, RefreshCw } from 'lucide-react';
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
import { Amount } from '../../../components/amount';
import { SupplierPicker } from '../../purchases/lib/supplier-picker';
import { useBaseCurrency } from '../../settings/queries';
import {
  useChangeRentContract,
  useGenerateRent,
  usePostRentCharges,
  useRentCharges,
  useRentContract,
  useRentContracts,
  useSaveRentContract,
  useSkipRentCharge,
  useUpdateRentCharge,
  useVehicleCostReport,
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
        <ChargesTable charges={contract.charges ?? []} showVehicle={false} />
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

function ChargesTable({ charges, showVehicle, selectable }: { charges: RentChargeDto[]; showVehicle: boolean; selectable?: boolean }) {
  const { t } = useTranslation();
  const post = usePostRentCharges();
  const skip = useSkipRentCharge();
  const [editing, setEditing] = useState<RentChargeDto | null>(null);
  const [voiding, setVoiding] = useState<RentChargeDto | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const voidCharge = useVoidRentCharge();
  const drafts = charges.filter((c) => c.status === 'draft');

  async function postIds(ids: string[]) {
    if (ids.length === 0) return;
    try {
      await post.mutateAsync(ids);
      setSelected([]);
      toast.success(t('fleet.rent.postedToast', { count: ids.length }));
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  async function skipOne(id: string) {
    try {
      await skip.mutateAsync({ id });
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  if (charges.length === 0) return <p className="py-4 text-center text-sm text-muted-foreground">{t('fleet.rent.noMonths')}</p>;
  return (
    <div className="grid gap-2">
      {selectable && drafts.length > 0 ? (
        <Can permission={FLEET.servicesManage}>
          <div className="flex justify-end">
            <Button size="sm" onClick={() => postIds(selected)} disabled={selected.length === 0 || post.isPending}>
              {t('fleet.rent.postSelected', { count: selected.length })}
            </Button>
          </div>
        </Can>
      ) : null}
      <Table>
        <TableHeader>
          <TableRow>
            {selectable ? (
              <TableHead className="w-8">
                <Checkbox
                  checked={drafts.length > 0 && selected.length === drafts.length}
                  onCheckedChange={(c) => setSelected(c === true ? drafts.map((d) => d.id) : [])}
                />
              </TableHead>
            ) : null}
            <TableHead>{t('fleet.rent.month')}</TableHead>
            <TableHead>{t('fleet.bills.number')}</TableHead>
            {showVehicle ? <TableHead>{t('fleet.vehicle')}</TableHead> : null}
            {showVehicle ? <TableHead>{t('fleet.rent.lessor')}</TableHead> : null}
            <TableHead>{t('fleet.rent.amount')}</TableHead>
            <TableHead>{t('fleet.rent.state')}</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {charges.map((c) => (
            <TableRow key={c.id} className={c.status === 'voided' || c.status === 'skipped' ? 'text-muted-foreground' : ''}>
              {selectable ? (
                <TableCell>
                  {c.status === 'draft' ? (
                    <Checkbox
                      checked={selected.includes(c.id)}
                      onCheckedChange={(v) => setSelected(v === true ? [...selected, c.id] : selected.filter((x) => x !== c.id))}
                    />
                  ) : null}
                </TableCell>
              ) : null}
              <TableCell className="whitespace-nowrap">{c.dueDate}</TableCell>
              <TableCell className="font-mono text-xs">{c.number}</TableCell>
              {showVehicle ? (
                <TableCell>
                  <Link className="text-primary hover:underline" to={`/fleet/vehicles/${c.vehicleId}`}>
                    {c.vehiclePlate}
                  </Link>
                </TableCell>
              ) : null}
              {showVehicle ? <TableCell>{c.supplierName}</TableCell> : null}
              <TableCell className={c.status === 'voided' ? 'line-through' : ''}>
                <Amount value={c.amount.amountMinorUnits} currency={c.amount.currency} />
                {c.notes ? <span className="block text-xs text-muted-foreground">{c.notes}</span> : null}
              </TableCell>
              <TableCell>
                <ChargeStatusBadge status={c.status} />
                {c.voidReason ? <span className="block text-xs text-muted-foreground">{c.voidReason}</span> : null}
              </TableCell>
              <TableCell>
                <Can permission={FLEET.servicesManage}>
                  <div className="flex justify-end gap-1">
                    {c.status === 'draft' ? (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(c)}>
                          {t('common.edit')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => skipOne(c.id)} disabled={skip.isPending}>
                          {t('fleet.rent.skip')}
                        </Button>
                        <Button size="sm" onClick={() => postIds([c.id])} disabled={post.isPending}>
                          {t('fleet.rent.post')}
                        </Button>
                      </>
                    ) : null}
                    {c.status === 'posted' ? (
                      <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setVoiding(c)}>
                        {t('fleet.services.void')}
                      </Button>
                    ) : null}
                  </div>
                </Can>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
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

/** /fleet/rent — months waiting for review (bulk post) and every rent contract. */
export function RentPage() {
  const { t } = useTranslation();
  const { data: drafts = [] } = useRentCharges({ status: 'draft' });
  const { data: contracts = [] } = useRentContracts();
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
      <Tabs defaultValue="review">
        <TabsList>
          <TabsTrigger value="review">
            {t('fleet.rent.review')} {drafts.length > 0 ? `(${drafts.length})` : ''}
          </TabsTrigger>
          <TabsTrigger value="contracts">{t('fleet.rent.contracts')}</TabsTrigger>
        </TabsList>
        <TabsContent value="review">
          <Card>
            <CardContent className="p-4">
              <ChargesTable charges={drafts} showVehicle selectable />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="contracts">
          <Card>
            <CardContent className="p-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('fleet.bills.number')}</TableHead>
                    <TableHead>{t('fleet.vehicle')}</TableHead>
                    <TableHead>{t('fleet.rent.lessor')}</TableHead>
                    <TableHead>{t('fleet.rent.startDate')}</TableHead>
                    <TableHead>{t('fleet.rent.monthlyAmount')}</TableHead>
                    <TableHead>{t('fleet.rent.nextDue')}</TableHead>
                    <TableHead>{t('fleet.rent.state')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {contracts.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="py-6 text-center text-sm text-muted-foreground">
                        {t('fleet.rent.noContracts')}
                      </TableCell>
                    </TableRow>
                  ) : null}
                  {contracts.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-mono text-xs">{c.number}</TableCell>
                      <TableCell>
                        <Link className="text-primary hover:underline" to={`/fleet/vehicles/${c.vehicleId}`}>
                          {c.vehiclePlate}
                        </Link>
                      </TableCell>
                      <TableCell>{c.supplierName}</TableCell>
                      <TableCell className="whitespace-nowrap">{c.startDate}</TableCell>
                      <TableCell>
                        <Amount value={c.monthlyAmount.amountMinorUnits} currency={c.monthlyAmount.currency} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{c.nextDueDate ?? '—'}</TableCell>
                      <TableCell>
                        <ContractStatusBadge status={c.status} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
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
