import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { CommissionBasisDto, CommissionPlanDto, CommissionPlanKindDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Checkbox,
  DataTable,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  useHasPermission,
} from '@erp-platform/ui';
import { Copy, Plus, Trash2 } from 'lucide-react';

import { ApiError } from '../../../../lib/api-client';
import { SALES } from '../../../../lib/permissions';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../../../../lib/money';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import {
  useCommissionPlans,
  useCopyRepTargets,
  useDeleteCommissionPlan,
  useRepTargets,
  useSaveCommissionPlan,
  useSaveRepTargets,
} from '../../api/sales-reps/commissions';

function errorText(err: unknown, fallback: string) {
  return err instanceof ApiError ? err.message : fallback;
}

/** 'YYYY-MM' of this month ± n. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

/** إعداد العمولات — commission plans and each rep's monthly target. */
export function CommissionSetupPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'targets' ? 'targets' : 'plans';
  return (
    <div className="grid gap-5">
      <PageHeader title={t('commissions.setup.title')} description={t('commissions.setup.subtitle')} />
      <Tabs value={tab} onValueChange={(v) => setParams(v === 'plans' ? {} : { tab: v }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="plans">{t('commissions.plans.tab')}</TabsTrigger>
          <TabsTrigger value="targets">{t('commissions.targets.tab')}</TabsTrigger>
        </TabsList>
        <TabsContent value="plans" className="mt-4">
          <PlansTab />
        </TabsContent>
        <TabsContent value="targets" className="mt-4">
          <TargetsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── plans ─────────────────────────────────────────────────────────────────

function describePlan(plan: CommissionPlanDto, t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (plan.kind === 'fixed') return t('commissions.plans.fixedSummary', { rate: plan.rate });
  return plan.tiers.map((tier) => t('commissions.plans.tierSummary', { from: tier.fromPercent, rate: tier.rate })).join(' · ');
}

function PlansTab() {
  const { t } = useTranslation();
  const { data, isLoading } = useCommissionPlans();
  const [editing, setEditing] = useState<CommissionPlanDto | 'new' | null>(null);
  const columns = useMemo<ColumnDef<CommissionPlanDto>[]>(
    () => [
      { accessorKey: 'name', header: t('commissions.plans.name'), cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
      { id: 'basis', header: t('commissions.plans.basis'), cell: ({ row }) => t(`commissions.basis.${row.original.basis}`) },
      { id: 'kind', header: t('commissions.plans.kind'), cell: ({ row }) => t(`commissions.kind.${row.original.kind}`) },
      { id: 'rule', header: t('commissions.plans.rule'), cell: ({ row }) => <span className="text-sm tabular-nums">{describePlan(row.original, t)}</span> },
      { accessorKey: 'repCount', header: t('commissions.plans.reps') },
      {
        id: 'active',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={row.original.isActive ? 'success' : 'neutral'} dot>
            {row.original.isActive ? t('common.active') : t('common.inactive')}
          </Badge>
        ),
      },
    ],
    [t],
  );
  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t('commissions.plans.hint')}</p>
        <Can permission={SALES.commissionsManage}>
          <Button onClick={() => setEditing('new')}>
            <Plus className="me-1 h-4 w-4" />
            {t('commissions.plans.add')}
          </Button>
        </Can>
      </div>
      <DataTable columns={columns} data={data ?? []} isLoading={isLoading} onRowClick={(p) => setEditing(p)} />
      <PlanDialog value={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

type TierRow = { from: string; rate: string };

function PlanDialog({ value, onClose }: { value: CommissionPlanDto | 'new' | null; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSaveCommissionPlan();
  const remove = useDeleteCommissionPlan();
  const canManage = useHasPermission(SALES.commissionsManage);
  const existing = value && value !== 'new' ? value : null;
  const blank = {
    name: '',
    basis: 'invoiced' as CommissionBasisDto,
    kind: 'fixed' as CommissionPlanKindDto,
    rate: '',
    tiers: [
      { from: '0', rate: '0' },
      { from: '80', rate: '1' },
      { from: '100', rate: '2' },
    ] as TierRow[],
    isActive: true,
  };
  const [form, setForm] = useState(blank);
  const [openedFor, setOpenedFor] = useState<typeof value>(null);
  if (value !== openedFor) {
    setOpenedFor(value);
    setForm(
      existing
        ? {
            name: existing.name,
            basis: existing.basis,
            kind: existing.kind,
            rate: existing.rate === null ? '' : String(existing.rate),
            tiers: existing.tiers.length ? existing.tiers.map((x) => ({ from: String(x.fromPercent), rate: String(x.rate) })) : blank.tiers,
            isActive: existing.isActive,
          }
        : blank,
    );
  }
  const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
  const rateOk = (v: number) => Number.isFinite(v) && v >= 0 && v <= 100;
  const tiers = form.tiers.map((x) => ({ fromPercent: num(x.from), rate: num(x.rate) }));
  const valid =
    form.name.trim() !== '' &&
    (form.kind === 'fixed' ? rateOk(num(form.rate)) : tiers.length > 0 && tiers.every((x) => Number.isFinite(x.fromPercent) && x.fromPercent >= 0 && rateOk(x.rate)));

  async function submit() {
    if (!valid) return;
    try {
      await save.mutateAsync({
        id: existing?.id,
        input: {
          name: form.name.trim(),
          basis: form.basis,
          kind: form.kind,
          rate: form.kind === 'fixed' ? num(form.rate) : null,
          tiers: form.kind === 'tiered' ? tiers : [],
          isActive: form.isActive,
        },
      });
      toast.success(t('commissions.saved'));
      onClose();
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  async function onDelete() {
    if (!existing || !(await confirmDialog(t('commissions.plans.deleteConfirm'), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(existing.id);
      onClose();
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  const setTier = (i: number, patch: Partial<TierRow>) => setForm({ ...form, tiers: form.tiers.map((x, j) => (j === i ? { ...x, ...patch } : x)) });

  return (
    <Dialog open={value !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{existing ? t('commissions.plans.edit') : t('commissions.plans.add')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="cp-name">{t('commissions.plans.name')}</Label>
            <Input id="cp-name" value={form.name} disabled={!canManage} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label>{t('commissions.plans.basis')}</Label>
              <Select value={form.basis} disabled={!canManage} onValueChange={(v) => setForm({ ...form, basis: v as CommissionBasisDto })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['invoiced', 'collected'] as const).map((b) => (
                    <SelectItem key={b} value={b}>
                      {t(`commissions.basis.${b}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>{t('commissions.plans.kind')}</Label>
              <Select value={form.kind} disabled={!canManage} onValueChange={(v) => setForm({ ...form, kind: v as CommissionPlanKindDto })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['fixed', 'tiered'] as const).map((k) => (
                    <SelectItem key={k} value={k}>
                      {t(`commissions.kind.${k}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t(`commissions.basisHint.${form.basis}`)}</p>
          {form.kind === 'fixed' ? (
            <div className="grid gap-1.5">
              <Label htmlFor="cp-rate">{t('commissions.plans.rate')}</Label>
              <Input id="cp-rate" dir="ltr" inputMode="decimal" disabled={!canManage} value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} placeholder="2" />
              <p className="text-xs text-muted-foreground">{t('commissions.plans.fixedHint')}</p>
            </div>
          ) : (
            <div className="grid gap-2">
              <div className="grid grid-cols-[1fr_1fr_auto] gap-2 text-xs text-muted-foreground">
                <span>{t('commissions.plans.tierFrom')}</span>
                <span>{t('commissions.plans.tierRate')}</span>
                <span />
              </div>
              {form.tiers.map((tier, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                  <Input dir="ltr" inputMode="decimal" aria-label={t('commissions.plans.tierFrom')} disabled={!canManage} value={tier.from} onChange={(e) => setTier(i, { from: e.target.value })} />
                  <Input dir="ltr" inputMode="decimal" aria-label={t('commissions.plans.tierRate')} disabled={!canManage} value={tier.rate} onChange={(e) => setTier(i, { rate: e.target.value })} />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canManage || form.tiers.length <= 1}
                    aria-label={t('common.delete')}
                    onClick={() => setForm({ ...form, tiers: form.tiers.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {canManage ? (
                <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setForm({ ...form, tiers: [...form.tiers, { from: '', rate: '' }] })}>
                  <Plus className="me-1 h-4 w-4" />
                  {t('commissions.plans.addTier')}
                </Button>
              ) : null}
              <p className="text-xs text-muted-foreground">{t('commissions.plans.tieredHint')}</p>
            </div>
          )}
          {existing ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={form.isActive} disabled={!canManage} onCheckedChange={(v) => setForm({ ...form, isActive: v === true })} />
              {t('common.active')}
            </label>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <div>
              {existing && canManage ? (
                <Button variant="ghost" className="text-destructive" onClick={onDelete} disabled={remove.isPending}>
                  {t('common.delete')}
                </Button>
              ) : null}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={onClose}>
                {t('common.cancel')}
              </Button>
              {canManage ? (
                <Button onClick={submit} disabled={!valid || save.isPending}>
                  {t('common.save')}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── monthly targets ─────────────────────────────────────────────────────

function TargetsTab() {
  const { t } = useTranslation();
  const [month, setMonth] = useState(currentMonth);
  const { data, isLoading } = useRepTargets(month);
  const save = useSaveRepTargets();
  const copy = useCopyRepTargets();
  const canManage = useHasPermission(SALES.commissionsManage);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editsFor, setEditsFor] = useState<string | null>(null);
  if (editsFor !== month) {
    setEditsFor(month);
    setEdits({});
  }
  const rows = data?.rows ?? [];
  const valueOf = (repId: string, saved: string | null) => edits[repId] ?? (saved === null ? '' : minorUnitsToDecimalString(saved));
  const parsed = rows.map((r) => {
    const text = valueOf(r.salesRepId, r.targetMinorUnits).trim();
    if (text === '') return { repId: r.salesRepId, minor: null as string | null, ok: true, changed: r.targetMinorUnits !== null };
    try {
      const minor = decimalToMinorUnits(text);
      return { repId: r.salesRepId, minor, ok: BigInt(minor) > 0n, changed: minor !== r.targetMinorUnits };
    } catch {
      return { repId: r.salesRepId, minor: null, ok: false, changed: true };
    }
  });
  const dirty = parsed.filter((p) => p.changed && edits[p.repId] !== undefined);
  const valid = parsed.every((p) => p.ok);

  async function submit() {
    try {
      await save.mutateAsync({ month, targets: dirty.map((p) => ({ salesRepId: p.repId, targetMinorUnits: p.minor })) });
      setEdits({});
      toast.success(t('commissions.saved'));
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  async function copyPrevious() {
    try {
      await copy.mutateAsync({ fromMonth: shiftMonth(month, -1), toMonth: month });
      setEdits({});
      toast.success(t('commissions.targets.copied'));
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="tg-month">{t('commissions.month')}</Label>
          <Input id="tg-month" type="month" className="w-44" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </div>
        {canManage ? (
          <Button variant="outline" onClick={copyPrevious} disabled={copy.isPending}>
            <Copy className="me-1 h-4 w-4" />
            {t('commissions.targets.copyPrevious', { month: shiftMonth(month, -1) })}
          </Button>
        ) : null}
        <p className="text-sm text-muted-foreground">{t('commissions.targets.hint', { currency: data?.currency ?? '' })}</p>
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('salesReps.name')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('commissions.plans.plan')}</th>
              <th className="w-56 px-3 py-2 text-start font-medium">{t('commissions.targets.target', { currency: data?.currency ?? '' })}</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={3} className="px-3 py-6 text-center text-muted-foreground">
                  {t('common.loading')}
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={3} className="px-3 py-6 text-center text-muted-foreground">
                  {t('commissions.targets.noReps')}
                </td>
              </tr>
            ) : (
              rows.map((r, i) => (
                <tr key={r.salesRepId} className="border-t">
                  <td className="px-3 py-2">
                    <span className="font-medium">{r.salesRepName}</span>
                    <span className="ms-2 text-xs text-muted-foreground tabular-nums">{r.salesRepCode}</span>
                    {!r.isActive ? <Badge variant="neutral" className="ms-2">{t('common.inactive')}</Badge> : null}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{r.planName ?? t('commissions.noPlan')}</td>
                  <td className="px-3 py-1.5">
                    <Input
                      dir="ltr"
                      inputMode="decimal"
                      aria-label={t('commissions.targets.target', { currency: data?.currency ?? '' })}
                      disabled={!canManage}
                      className={parsed[i]?.ok ? undefined : 'border-destructive'}
                      value={valueOf(r.salesRepId, r.targetMinorUnits)}
                      onChange={(e) => setEdits({ ...edits, [r.salesRepId]: e.target.value })}
                    />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {canManage ? (
        <div className="flex justify-end">
          <Button onClick={submit} disabled={!valid || dirty.length === 0 || save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
