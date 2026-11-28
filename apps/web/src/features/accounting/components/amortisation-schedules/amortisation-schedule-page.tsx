import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { AmortisationKindDto, AmortisationScheduleDetailDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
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
  Textarea,
  toast,
} from '@erp-platform/ui';
import { Ban, CheckCircle2, Play, Trash2 } from 'lucide-react';

import {
  useActivateAmortisationSchedule,
  useAmortisationSchedule,
  useCancelAmortisationSchedule,
  useDeleteAmortisationSchedule,
  usePostDueAmortisation,
  useSaveAmortisationSchedule,
} from '../../api/amortisation-schedules/queries';
import { ApiError } from '../../../../lib/api-client';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../../../../lib/money';
import { formatDate, todayIso } from '../../../../lib/format-date';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { DocumentBody, DocumentHeaderBar, SectionCard } from '../../../../components/document/document-layout';
import { useBaseCurrency, useBranches } from '../../../settings/queries';
import { AccountPicker } from '../account-picker';
import { usePostableAccounts } from '../../hooks/use-postable-accounts';
import { useActiveCostCenters } from '../../hooks/use-active-cost-centers';
import { AMORTISATION_LINE_VARIANT, AMORTISATION_STATUS_VARIANT } from './amortisation-status';
import { useReportAmortisationRun } from './amortisation-schedules-page';
import { DocumentHistory } from '../../../../components/document/document-history';

const NONE = '__none__';
const ACCOUNT_TYPES: Record<AmortisationKindDto, { balance: string; pnl: string }> = {
  prepaid_expense: { balance: 'asset', pnl: 'expense' },
  deferred_revenue: { balance: 'liability', pnl: 'revenue' },
};

function toMinor(text: string): string | null {
  if (text.trim() === '') return null;
  try {
    return decimalToMinorUnits(text.trim());
  } catch {
    return null;
  }
}

/** Same split as the server: equal shares, the last month takes the rounding rest. */
function previewLines(totalMinor: string | null, startMonth: string, months: number): { periodEnd: string; amount: string }[] {
  if (!totalMinor || !/^\d{4}-\d{2}$/.test(startMonth) || !Number.isInteger(months) || months < 1 || months > 600) return [];
  const total = BigInt(totalMinor);
  const count = BigInt(months);
  const share = total / count;
  if (share <= 0n) return [];
  const [y, m] = startMonth.split('-').map(Number) as [number, number];
  return Array.from({ length: months }, (_, i) => {
    const index = y * 12 + (m - 1) + i;
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
      periodEnd: `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`,
      amount: (i === months - 1 ? total - share * (count - 1n) : share).toString(),
    };
  });
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** /accounting/amortisation/new and /:id — the schedule form, its monthly preview and each month's status. */
export function AmortisationSchedulePage() {
  const { id } = useParams<{ id: string }>();
  const { data, isLoading } = useAmortisationSchedule(id);
  if (id && isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  return <ScheduleEditor key={data?.id ?? 'new'} schedule={id ? data : undefined} />;
}

function ScheduleEditor({ schedule }: { schedule: AmortisationScheduleDetailDto | undefined }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currency = useBaseCurrency();
  const save = useSaveAmortisationSchedule();
  const activate = useActivateAmortisationSchedule();
  const cancel = useCancelAmortisationSchedule();
  const remove = useDeleteAmortisationSchedule();
  const run = usePostDueAmortisation();
  const report = useReportAmortisationRun();
  const postable = usePostableAccounts();
  const costCenters = useActiveCostCenters();
  const { data: branches } = useBranches();

  const [kind, setKind] = useState<AmortisationKindDto>(schedule?.kind ?? 'prepaid_expense');
  const [name, setName] = useState(schedule?.name ?? '');
  const [total, setTotal] = useState(schedule ? minorUnitsToDecimalString(schedule.totalMinorUnits) : '');
  const [startMonth, setStartMonth] = useState((schedule?.startMonth ?? todayIso()).slice(0, 7));
  const [months, setMonths] = useState(schedule ? String(schedule.months) : '12');
  const [balanceAccountId, setBalanceAccountId] = useState(schedule?.balanceAccountId ?? '');
  const [pnlAccountId, setPnlAccountId] = useState(schedule?.pnlAccountId ?? '');
  const [costCenterId, setCostCenterId] = useState(schedule?.costCenterId ?? NONE);
  const [branchId, setBranchId] = useState(schedule?.branchId ?? NONE);
  const [notes, setNotes] = useState(schedule?.notes ?? '');
  const [error, setError] = useState<string | null>(null);

  const editable = !schedule || schedule.status === 'draft';
  const types = ACCOUNT_TYPES[kind];
  const balanceAccounts = useMemo(() => postable.filter((a) => a.accountType === types.balance), [postable, types.balance]);
  const pnlAccounts = useMemo(() => postable.filter((a) => a.accountType === types.pnl), [postable, types.pnl]);
  const preview = useMemo(() => previewLines(toMinor(total), startMonth, Number(months)), [total, startMonth, months]);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!editable) return;
    setError(null);
    const totalMinor = toMinor(total);
    const monthCount = Number(months);
    if (!name.trim() || !totalMinor || totalMinor === '0' || !/^\d{4}-\d{2}$/.test(startMonth) || !Number.isInteger(monthCount) || monthCount < 1 || monthCount > 600) {
      setError(t('accounting.amortisation.formError'));
      return;
    }
    if (!balanceAccountId || !pnlAccountId) {
      setError(t('accounting.amortisation.accountsRequired'));
      return;
    }
    try {
      const saved = await save.mutateAsync({
        id: schedule?.id ?? null,
        input: {
          kind,
          name: name.trim(),
          totalMinorUnits: totalMinor,
          startMonth: `${startMonth}-01`,
          months: monthCount,
          balanceAccountId,
          pnlAccountId,
          costCenterId: costCenterId === NONE ? null : costCenterId,
          branchId: branchId === NONE ? null : branchId,
          notes: notes.trim() || null,
        },
      });
      toast.success(t('accounting.amortisation.saved'));
      if (!schedule) navigate(`/accounting/amortisation/${saved.id}`, { replace: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  async function act(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      toast.success(success);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  async function onActivate() {
    if (!schedule || !(await confirmDialog(t('accounting.amortisation.activateConfirm', { name: schedule.name })))) return;
    await act(() => activate.mutateAsync(schedule.id), t('accounting.amortisation.activated'));
  }

  async function onCancel() {
    if (!schedule || !(await confirmDialog(t('accounting.amortisation.cancelConfirm', { name: schedule.name }), { tone: 'danger' }))) return;
    await act(() => cancel.mutateAsync(schedule.id), t('accounting.amortisation.cancelled'));
  }

  async function onDelete() {
    if (!schedule || !(await confirmDialog(t('accounting.amortisation.deleteConfirm', { name: schedule.name }), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(schedule.id);
      navigate('/accounting/amortisation');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  async function onPostDue() {
    if (!schedule) return;
    try {
      report(await run.mutateAsync(schedule.id));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void submit();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const showServerLines = schedule !== undefined && schedule.status !== 'draft';

  return (
    <form onSubmit={submit}>
      <DocumentHeaderBar
        backTo="/accounting/amortisation"
        backLabel={t('accounting.tabs.amortisation')}
        eyebrow={t(`accounting.amortisation.kinds.${schedule?.kind ?? kind}`)}
        title={schedule ? schedule.name : t('accounting.amortisation.new')}
        status={
          schedule ? (
            <Badge variant={AMORTISATION_STATUS_VARIANT[schedule.status]} dot>
              {t(`accounting.amortisation.statuses.${schedule.status}`)}
            </Badge>
          ) : null
        }
        actions={
          <Can permission="accounting.manage">
            {schedule?.status === 'draft' ? (
              <Button type="button" variant="ghost" onClick={onDelete} disabled={remove.isPending}>
                <Trash2 className="me-1 h-4 w-4" />
                {t('common.delete')}
              </Button>
            ) : null}
            {schedule?.status === 'active' ? (
              <>
                <Button type="button" variant="ghost" onClick={onCancel} disabled={cancel.isPending}>
                  <Ban className="me-1 h-4 w-4" />
                  {t('accounting.amortisation.cancel')}
                </Button>
                <Button type="button" variant="outline" onClick={onPostDue} disabled={run.isPending} title={t('accounting.amortisation.postDueHint')}>
                  <Play className="me-1 h-4 w-4" />
                  {t('accounting.amortisation.postDue')}
                </Button>
              </>
            ) : null}
            {schedule?.status === 'draft' ? (
              <Button type="button" variant="outline" onClick={onActivate} disabled={activate.isPending}>
                <CheckCircle2 className="me-1 h-4 w-4" />
                {t('accounting.amortisation.activate')}
              </Button>
            ) : null}
            {editable ? (
              <Button type="submit" disabled={save.isPending} title="Ctrl+S">
                {t('common.save')}
              </Button>
            ) : null}
          </Can>
        }
      />
      <DocumentBody
        main={
          <fieldset disabled={!editable} className="flex min-w-0 flex-col gap-5">
            <SectionCard title={t('accounting.amortisation.basics')} description={editable ? t('accounting.amortisation.recognitionHint') : t('accounting.amortisation.lockedHint')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('accounting.amortisation.kind')}>
                  <Select
                    value={kind}
                    onValueChange={(value) => {
                      setKind(value as AmortisationKindDto);
                      setBalanceAccountId('');
                      setPnlAccountId('');
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="prepaid_expense">{t('accounting.amortisation.kinds.prepaid_expense')}</SelectItem>
                      <SelectItem value="deferred_revenue">{t('accounting.amortisation.kinds.deferred_revenue')}</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field label={t('accounting.amortisation.name')} htmlFor="am-name">
                  <Input id="am-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('accounting.amortisation.namePlaceholder')} />
                </Field>
                <Field label={t('accounting.amortisation.total')} htmlFor="am-total">
                  <Input id="am-total" inputMode="decimal" dir="ltr" className="text-end" value={total} onChange={(e) => setTotal(e.target.value)} />
                </Field>
                <Field label={t('accounting.amortisation.startMonth')} htmlFor="am-start">
                  <Input id="am-start" type="month" value={startMonth} onChange={(e) => setStartMonth(e.target.value)} />
                </Field>
                <Field label={t('accounting.amortisation.months')} htmlFor="am-months">
                  <Input id="am-months" inputMode="numeric" dir="ltr" className="text-end" value={months} onChange={(e) => setMonths(e.target.value.replace(/\D/g, ''))} />
                </Field>
              </div>
            </SectionCard>

            <SectionCard title={t('accounting.amortisation.accounts')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t(kind === 'prepaid_expense' ? 'accounting.amortisation.prepaidAccount' : 'accounting.amortisation.deferredAccount')}
                  hint={t(kind === 'prepaid_expense' ? 'accounting.amortisation.prepaidAccountHint' : 'accounting.amortisation.deferredAccountHint')}
                >
                  <AccountPicker
                    value={balanceAccountId || null}
                    onChange={(accountId) => setBalanceAccountId(accountId)}
                    accounts={balanceAccounts.length > 0 ? balanceAccounts : undefined}
                    className={!editable ? 'pointer-events-none opacity-70' : undefined}
                  />
                </Field>
                <Field label={t(kind === 'prepaid_expense' ? 'accounting.amortisation.expenseAccount' : 'accounting.amortisation.revenueAccount')}>
                  <AccountPicker
                    value={pnlAccountId || null}
                    onChange={(accountId) => setPnlAccountId(accountId)}
                    accounts={pnlAccounts.length > 0 ? pnlAccounts : undefined}
                    className={!editable ? 'pointer-events-none opacity-70' : undefined}
                  />
                </Field>
                <Field label={t('accounting.amortisation.costCenter')}>
                  <Select value={costCenterId} onValueChange={setCostCenterId}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t('accounting.amortisation.noCostCenter')}</SelectItem>
                      {costCenters.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.code} — {c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label={t('accounting.amortisation.branch')}>
                  <Select value={branchId} onValueChange={setBranchId}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t('accounting.amortisation.noBranch')}</SelectItem>
                      {(branches ?? []).map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <div className="mt-4">
                <Field label={t('accounting.journalEntries.notes')} htmlFor="am-notes">
                  <Textarea id="am-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </Field>
              </div>
              {error ? <p className="mt-3 text-sm text-destructive">{error}</p> : null}
            </SectionCard>
          </fieldset>
        }
        side={<>
            {schedule ? (
              <SectionCard title={t('accounting.amortisation.summary')}>
                <dl className="grid gap-2.5 text-sm">
                  {[
                    { label: t('accounting.amortisation.total'), value: <Amount value={schedule.totalMinorUnits} currency={currency} /> },
                    { label: t('accounting.amortisation.released'), value: <Amount value={schedule.releasedMinorUnits} currency={currency} /> },
                    { label: t('accounting.amortisation.remaining'), value: <Amount value={schedule.remainingMinorUnits} currency={currency} className="font-semibold" /> },
                    { label: t('accounting.amortisation.releasedMonths'), value: `${schedule.releasedMonths} / ${schedule.months}` },
                    { label: t('accounting.amortisation.nextRelease'), value: schedule.nextPeriodEnd ? formatDate(schedule.nextPeriodEnd) : '—' },
                  ].map((item) => (
                    <div key={item.label} className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">{item.label}</dt>
                      <dd className="tabular-nums">{item.value}</dd>
                    </div>
                  ))}
                </dl>
              </SectionCard>
            ) : null}
            <SectionCard title={t('accounting.amortisation.scheduleTitle')} flush>
              {showServerLines ? (
                <div className="max-h-[28rem] overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('accounting.amortisation.month')}</TableHead>
                        <TableHead className="text-end">{t('accounting.amortisation.amount')}</TableHead>
                        <TableHead>{t('common.status')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {schedule.lines.map((line) => (
                        <TableRow key={line.id}>
                          <TableCell className="tabular-nums">{line.periodEnd.slice(0, 7)}</TableCell>
                          <TableCell className={AMOUNT_CELL}>
                            <Amount value={line.amountMinorUnits} hideCurrency />
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col items-start gap-0.5">
                              <Badge variant={AMORTISATION_LINE_VARIANT[line.status]} title={line.lastError ?? undefined}>
                                {t(`accounting.amortisation.lineStatuses.${line.status}`)}
                              </Badge>
                              {line.journalEntryId ? (
                                <Link className="text-xs text-primary hover:underline" to={`/accounting/journal-entries/${line.journalEntryId}`}>
                                  {line.journalEntryNumber ?? t('accounting.amortisation.viewEntry')}
                                </Link>
                              ) : null}
                              {line.status === 'failed' && line.lastError ? <span className="text-xs text-destructive">{line.lastError}</span> : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : preview.length === 0 ? (
                <p className="px-5 pb-5 text-sm text-muted-foreground">{t('accounting.amortisation.previewEmpty')}</p>
              ) : (
                <div className="max-h-[28rem] overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('accounting.amortisation.month')}</TableHead>
                        <TableHead className="text-end">{t('accounting.amortisation.amount')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {preview.map((line) => (
                        <TableRow key={line.periodEnd}>
                          <TableCell className="tabular-nums">{line.periodEnd.slice(0, 7)}</TableCell>
                          <TableCell className={AMOUNT_CELL}>
                            <Amount value={line.amount} hideCurrency />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </SectionCard>
            {schedule ? <DocumentHistory entityType="amortisation_schedule" entityId={schedule.id} /> : null}
          </>}
      />
    </form>
  );
}
