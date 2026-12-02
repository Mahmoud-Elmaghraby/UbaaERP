import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { CommissionSheetDto, CommissionSheetLineDto, CommissionSheetStatusDto, CommissionSheetSummaryDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  DataTable,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  Skeleton,
  toast,
  useHasPermission,
} from '@erp-platform/ui';
import { CheckCircle2, Download, FileQuestion, Plus, RefreshCw, Settings2, Trash2, Undo2, Wallet } from 'lucide-react';

import { ApiError } from '../../../../lib/api-client';
import { SALES } from '../../../../lib/permissions';
import { decimalToMinorUnits, formatAmount, formatMoney, minorUnitsToDecimalString } from '../../../../lib/money';
import { downloadXlsx } from '../../../../lib/xlsx';
import { formatDate } from '../../../../lib/format-date';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { TreasurySelect } from '../../../../components/document/treasury-select';
import { VoidPaymentDialog } from '../../../../components/document/void-payment-dialog';
import { DocumentBody, DocumentHeaderBar, SectionCard } from '../../../../components/document/document-layout';
import {
  useCommissionLineDocuments,
  useCommissionSheet,
  useCommissionSheetAction,
  useCreateCommissionSheet,
  useDeleteCommissionSheet,
} from '../../api/sales-reps/commissions';
import { useSalesReps } from '../../api/sales-reps/queries';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { SelectFilter } from '../../../../components/list/select-filter';
import { currentMonth, shiftMonth } from './commission-setup-page';

const PATH = '/sales/commissions';
const STATUS_VARIANT: Record<CommissionSheetStatusDto, 'warning' | 'success' | 'danger'> = { draft: 'warning', approved: 'success', voided: 'danger' };

function errorText(err: unknown, fallback: string) {
  return err instanceof ApiError ? err.message : fallback;
}

function amount(minor: string) {
  return <span className="tabular-nums">{formatAmount(minor)}</span>;
}

/** 'YYYY-MM' → its last day. */
function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, '0')}`;
}

// ── list ──────────────────────────────────────────────────────────────────

type SheetTab = 'all' | CommissionSheetStatusDto;
const SHEET_TABS: readonly SheetTab[] = ['all', 'draft', 'approved', 'voided'];
const SHEET_FILTER_KEYS = ['rep'] as const;

/**
 * كشوف عمولات المناديب — server-paged (gap #59): status tabs with counts, month range, a rep (sheets with a line for
 * him), search by number / month, the commission of the whole result and what is still unsettled, Excel export.
 */
export function CommissionSheetsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const { data: reps = [] } = useSalesReps();
  const repOptions = useMemo(() => reps.map((r) => ({ id: r.id, name: `${r.name} · ${r.code}` })), [reps]);
  const columns = useMemo<ColumnDef<CommissionSheetSummaryDto>[]>(
    () => [
      { accessorKey: 'number', header: t('commissions.sheets.number'), cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{row.original.number}</span> },
      { accessorKey: 'month', header: t('commissions.month'), cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.month}</span> },
      { accessorKey: 'repCount', header: t('commissions.sheets.repCount') },
      { id: 'total', header: t('commissions.sheets.total'), cell: ({ row }) => <span className="font-semibold">{amount(row.original.totalMinorUnits)}</span> },
      { id: 'settled', header: t('commissions.sheets.settled'), cell: ({ row }) => amount(row.original.settledMinorUnits) },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => <Badge variant={STATUS_VARIANT[row.original.status]}>{t(`commissions.sheets.statuses.${row.original.status}`)}</Badge>,
      },
    ],
    [t],
  );
  const newButton = (
    <Can permission={SALES.commissionsManage}>
      <Button onClick={() => setCreating(true)}>
        <Plus className="me-1 h-4 w-4" />
        {t('commissions.sheets.add')}
      </Button>
    </Can>
  );
  return (
    <>
      <ServerDocumentList<CommissionSheetSummaryDto, SheetTab>
        title={t('commissions.sheets.title')}
        description={t('commissions.sheets.subtitle')}
        headerActions={
          <Button variant="outline" onClick={() => navigate('/sales/commissions/setup')}>
            <Settings2 className="me-1 h-4 w-4" />
            {t('commissions.setup.title')}
          </Button>
        }
        newButton={newButton}
        path="/commission-sheets"
        queryKey={['commissions', 'sheets']}
        tabs={SHEET_TABS}
        tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`commissions.sheets.statuses.${tab}`))}
        extraFilterKeys={SHEET_FILTER_KEYS}
        extraQuery={(params) => ({ salesRepId: params.get('rep') ?? undefined })}
        toolbarExtra={({ params, update }) => (
          <SelectFilter
            value={params.get('rep')}
            onChange={(rep) => update({ rep })}
            options={repOptions}
            allLabel={t('commissions.sheets.allReps')}
            label={t('commissions.sheets.rep')}
            className="w-52"
          />
        )}
        branches={false}
        columns={columns}
        searchPlaceholder={t('commissions.sheets.search')}
        onRowClick={(r) => navigate(`${PATH}/${r.id}`)}
        totals={{ count: (count) => t('commissions.sheets.count', { count }), outstanding: t('commissions.sheets.totals.open') }}
        exportSpec={{
          fileName: 'commission-sheets',
          header: [
            t('commissions.sheets.number'),
            t('commissions.month'),
            t('commissions.sheets.repCount'),
            t('commissions.sheets.total'),
            t('commissions.sheets.settled'),
            t('common.status'),
          ],
          row: (r) => [
            r.number,
            r.month,
            r.repCount,
            Number(minorUnitsToDecimalString(r.totalMinorUnits)),
            Number(minorUnitsToDecimalString(r.settledMinorUnits)),
            t(`commissions.sheets.statuses.${r.status}`),
          ],
        }}
      />
      <NewSheetDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function NewSheetDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const create = useCreateCommissionSheet();
  const [month, setMonth] = useState(() => shiftMonth(currentMonth(), -1));
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setMonth(shiftMonth(currentMonth(), -1));
  }
  async function submit() {
    try {
      const sheet = await create.mutateAsync({ month });
      onClose();
      navigate(`${PATH}/${sheet.id}`);
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('commissions.sheets.add')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="cs-month">{t('commissions.month')}</Label>
            <Input id="cs-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground">{t('commissions.sheets.createHint')}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button onClick={submit} disabled={!/^\d{4}-\d{2}$/.test(month) || create.isPending}>
              {t('commissions.sheets.calculate')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── one sheet ─────────────────────────────────────────────────────────────

/** /sales/commissions/:id — review, adjust, approve, pay. */
export function CommissionSheetPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { data: sheet, isLoading, isError } = useCommissionSheet(id);
  const act = useCommissionSheetAction(id ?? '');
  const remove = useDeleteCommissionSheet();
  const [lineId, setLineId] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [voidingPaymentId, setVoidingPaymentId] = useState<string | null>(null);

  if (isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (isError || !sheet) return <EmptyState icon={<FileQuestion />} title={t('commissions.sheets.notFound')} />;
  const line = sheet.lines.find((l) => l.id === lineId) ?? null;
  const draft = sheet.status === 'draft';
  const unpaidTreasury = sheet.lines.filter((l) => l.settlement === 'treasury' && !l.settled && BigInt(l.commissionMinorUnits) > 0n);
  const anySettled = sheet.lines.some((l) => l.settled);

  async function run(a: Parameters<typeof act.mutateAsync>[0], confirmText?: string) {
    if (confirmText && !(await confirmDialog(confirmText))) return;
    try {
      await act.mutateAsync(a);
      toast.success(t('commissions.saved'));
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  async function confirmVoid(input: { reason: string; date: string }): Promise<boolean> {
    try {
      await act.mutateAsync({ action: 'void', input });
      toast.success(t('commissions.sheets.voided'));
      return true;
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
      return false;
    }
  }

  async function confirmVoidPayment(input: { reason: string; date: string }): Promise<boolean> {
    if (!voidingPaymentId) return false;
    try {
      await act.mutateAsync({ action: 'voidPayment', paymentId: voidingPaymentId, input });
      toast.success(t('commissions.payments.voided'));
      return true;
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
      return false;
    }
  }

  async function onDelete() {
    if (!sheet || !(await confirmDialog(t('commissions.sheets.deleteConfirm'), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(sheet.id);
      navigate(PATH, { replace: true });
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  function exportSheet() {
    if (!sheet) return;
    const n = (minor: string | null) => (minor === null ? '' : Number(minorUnitsToDecimalString(minor)));
    downloadXlsx(
      `${sheet.number}-${sheet.month}`,
      [
        t('salesReps.code'),
        t('salesReps.name'),
        t('commissions.plans.plan'),
        t('commissions.plans.basis'),
        t('commissions.lines.base'),
        t('commissions.lines.target'),
        t('commissions.lines.achievement'),
        t('commissions.lines.rate'),
        t('commissions.lines.computed'),
        t('commissions.lines.adjustment'),
        t('commissions.lines.commission'),
        t('commissions.lines.settlement'),
      ],
      sheet.lines.map((l) => [
        l.salesRepCode,
        l.salesRepName,
        l.planName,
        t(`commissions.basis.${l.basis}`),
        n(l.baseMinorUnits),
        n(l.targetMinorUnits),
        l.achievementPercent ?? '',
        l.rate,
        n(l.computedMinorUnits),
        n(l.adjustmentMinorUnits),
        n(l.commissionMinorUnits),
        l.settlement ? t(`commissions.settlement.${l.settlement}`) : '',
      ]),
    );
  }

  const columns: ColumnDef<CommissionSheetLineDto>[] = [
    {
      id: 'rep',
      header: t('salesReps.name'),
      accessorFn: (r) => `${r.salesRepName} ${r.salesRepCode}`,
      cell: ({ row }) => (
        <span className="flex min-w-48 flex-col">
          <span className="whitespace-nowrap font-medium">{row.original.salesRepName}</span>
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {row.original.planName} · {t(`commissions.basis.${row.original.basis}`)}
            {row.original.warnings.length ? <span className="ms-1 text-warning">● {row.original.warnings.map((w) => t(`commissions.warnings.${w}`)).join('، ')}</span> : null}
          </span>
        </span>
      ),
    },
    { id: 'base', header: t('commissions.lines.base'), cell: ({ row }) => amount(row.original.baseMinorUnits) },
    {
      id: 'target',
      header: t('commissions.lines.target'),
      cell: ({ row }) => (row.original.targetMinorUnits === null ? <span className="text-muted-foreground">—</span> : amount(row.original.targetMinorUnits)),
    },
    {
      id: 'achievement',
      header: t('commissions.lines.achievement'),
      cell: ({ row }) => (row.original.achievementPercent === null ? <span className="text-muted-foreground">—</span> : <span className="tabular-nums">{row.original.achievementPercent}%</span>),
    },
    { id: 'rate', header: t('commissions.lines.rate'), cell: ({ row }) => <span className="tabular-nums">{row.original.rate}%</span> },
    {
      id: 'adjustment',
      header: t('commissions.lines.adjustment'),
      cell: ({ row }) => (row.original.adjustmentMinorUnits === '0' ? <span className="text-muted-foreground">—</span> : amount(row.original.adjustmentMinorUnits)),
    },
    { id: 'commission', header: t('commissions.lines.commission'), cell: ({ row }) => <span className="font-semibold">{amount(row.original.commissionMinorUnits)}</span> },
    {
      id: 'settlement',
      header: t('commissions.lines.settlement'),
      cell: ({ row }) =>
        row.original.settlement ? (
          <span className="flex items-center gap-1 text-sm">
            {row.original.settled ? <CheckCircle2 className="h-4 w-4 text-success" /> : null}
            {t(`commissions.settlement.${row.original.settlement}`)}
            {row.original.settledBy ? <span className="text-xs text-muted-foreground tabular-nums">({row.original.settledBy})</span> : null}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
  ];

  return (
    <>
      <DocumentHeaderBar
        backTo={PATH}
        backLabel={t('documents.back')}
        eyebrow={t('commissions.sheets.title')}
        title={`${sheet.number} — ${sheet.month}`}
        status={<Badge variant={STATUS_VARIANT[sheet.status]}>{t(`commissions.sheets.statuses.${sheet.status}`)}</Badge>}
        actions={
          <>
            <Button variant="outline" onClick={exportSheet}>
              <Download className="me-1 h-4 w-4" />
              {t('commissions.sheets.excel')}
            </Button>
            {draft ? (
              <Can permission={SALES.commissionsManage}>
                <Button variant="ghost" className="text-destructive" aria-label={t('common.delete')} onClick={onDelete}>
                  <Trash2 className="h-4 w-4" />
                </Button>
                <Button variant="outline" disabled={act.isPending} onClick={() => run({ action: 'recalculate' })}>
                  <RefreshCw className="me-1 h-4 w-4" />
                  {t('commissions.sheets.recalculate')}
                </Button>
              </Can>
            ) : null}
            {draft ? (
              <Can permission={SALES.commissionsApprove}>
                <Button disabled={act.isPending} onClick={() => run({ action: 'approve' }, t('commissions.sheets.approveConfirm', { month: sheet.month, date: monthEnd(sheet.month) }))}>
                  {t('commissions.sheets.approve')}
                </Button>
              </Can>
            ) : null}
            {sheet.status === 'approved' && !anySettled ? (
              <Can permission={SALES.commissionsApprove}>
                <Button variant="outline" className="text-destructive" onClick={() => setVoiding(true)}>
                  <Undo2 className="me-1 h-4 w-4" />
                  {t('commissions.sheets.void')}
                </Button>
              </Can>
            ) : null}
            {sheet.status === 'approved' && unpaidTreasury.length ? (
              <Can permission={SALES.commissionsManage}>
                <Button onClick={() => setPaying(true)}>
                  <Wallet className="me-1 h-4 w-4" />
                  {t('commissions.payments.pay')}
                </Button>
              </Can>
            ) : null}
          </>
        }
      />
      <DocumentBody
        main={
          <>
            {sheet.status === 'voided' ? (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2.5 text-sm font-medium text-danger">
                {t('commissions.sheets.voidNotice', { date: formatDate(sheet.voidDate ?? ''), reason: sheet.voidReason ?? '' })}
              </p>
            ) : null}
            {draft ? <p className="rounded-lg bg-info-soft px-3 py-2.5 text-sm text-info">{t('commissions.sheets.draftNotice')}</p> : null}
            <div className="grid gap-3 sm:grid-cols-3">
              {(
                [
                  ['total', sheet.totalMinorUnits],
                  ['settled', sheet.settledMinorUnits],
                  ['open', (BigInt(sheet.totalMinorUnits) - BigInt(sheet.settledMinorUnits)).toString()],
                ] as const
              ).map(([key, minor]) => (
                <div key={key} className="rounded-xl border bg-card p-4 shadow-card">
                  <p className="text-xs text-muted-foreground">{t(`commissions.sheets.totals.${key}`)}</p>
                  <p className="mt-1 text-lg font-semibold tabular-nums">{formatMoney(minor, sheet.currency)}</p>
                </div>
              ))}
            </div>
            <SectionCard flush>
              <DataTable columns={columns} data={sheet.lines} searchable searchPlaceholder={t('salesReps.search')} onRowClick={(l) => setLineId(l.id)} />
            </SectionCard>
            {sheet.payments.length ? (
              <SectionCard title={t('commissions.payments.title')}>
                <ul className="grid gap-1 text-sm">
                  {sheet.payments.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-2 tabular-nums">
                      <span className={p.status === 'voided' ? 'text-muted-foreground line-through' : undefined}>
                        {p.number} — {p.date} — {p.treasuryName} — {formatMoney(p.amountMinorUnits, sheet.currency)} ({t('commissions.payments.reps', { count: p.lineCount })})
                      </span>
                      {p.status === 'voided' ? (
                        <Badge variant="danger" title={p.voidReason ?? undefined}>
                          {t('commissions.payments.voidedOn', { date: formatDate(p.voidDate ?? '') })}
                        </Badge>
                      ) : (
                        <Can permission={SALES.commissionsManage}>
                          <Button variant="ghost" size="sm" className="h-7 text-destructive" onClick={() => setVoidingPaymentId(p.id)}>
                            {t('commissions.payments.void')}
                          </Button>
                        </Can>
                      )}
                    </li>
                  ))}
                </ul>
              </SectionCard>
            ) : null}
          </>
        }
      />
      <LineDialog sheet={sheet} line={line} onClose={() => setLineId(null)} />
      <PayDialog sheet={sheet} open={paying} onClose={() => setPaying(false)} />
      <VoidPaymentDialog
        open={voiding}
        onOpenChange={setVoiding}
        number={sheet.number}
        paymentDate={monthEnd(sheet.month)}
        title={t('commissions.sheets.voidTitle', { number: sheet.number })}
        description={t('commissions.sheets.voidDescription')}
        confirmLabel={t('commissions.sheets.void')}
        busy={act.isPending}
        onConfirm={confirmVoid}
      />
      <VoidPaymentDialog
        open={voidingPaymentId !== null}
        onOpenChange={(o) => !o && setVoidingPaymentId(null)}
        number={sheet.payments.find((p) => p.id === voidingPaymentId)?.number ?? ''}
        paymentDate={sheet.payments.find((p) => p.id === voidingPaymentId)?.date ?? null}
        title={t('commissions.payments.voidTitle', { number: sheet.payments.find((p) => p.id === voidingPaymentId)?.number ?? '' })}
        description={t('commissions.payments.voidDescription')}
        confirmLabel={t('commissions.payments.void')}
        busy={act.isPending}
        onConfirm={confirmVoidPayment}
      />
    </>
  );
}

function LineDialog({ sheet, line, onClose }: { sheet: CommissionSheetDto; line: CommissionSheetLineDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const act = useCommissionSheetAction(sheet.id);
  const canEdit = useHasPermission(SALES.commissionsManage) && sheet.status === 'draft';
  const { data: documents, isLoading } = useCommissionLineDocuments(sheet.id, line?.id ?? null);
  const [form, setForm] = useState({ adjustment: '', note: '' });
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if ((line?.id ?? null) !== openedFor) {
    setOpenedFor(line?.id ?? null);
    if (line) setForm({ adjustment: minorUnitsToDecimalString(line.adjustmentMinorUnits), note: line.adjustmentNote ?? '' });
  }
  if (!line) return null;
  let adjustment: string | null = null;
  try {
    adjustment = decimalToMinorUnits(form.adjustment.trim() || '0');
  } catch {
    adjustment = null;
  }
  const total = adjustment === null ? null : BigInt(line.computedMinorUnits) + BigInt(adjustment);
  const valid = adjustment !== null && total !== null && total >= 0n && (adjustment === '0' || form.note.trim() !== '');

  async function save() {
    if (!line || !valid || adjustment === null) return;
    try {
      await act.mutateAsync({ action: 'adjustLine', lineId: line.id, input: { adjustmentMinorUnits: adjustment, adjustmentNote: form.note.trim() || null } });
      toast.success(t('commissions.saved'));
      onClose();
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  const row = (label: string, value: string, strong = false) => (
    <div className={`flex justify-between gap-4 py-0.5 ${strong ? 'border-t pt-1.5 font-semibold' : ''}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {line.salesRepName} — {sheet.month}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-5 text-sm sm:grid-cols-2">
          <div className="grid content-start">
            {row(t('commissions.plans.plan'), `${line.planName} (${t(`commissions.kind.${line.kind}`)})`)}
            {row(t('commissions.plans.basis'), t(`commissions.basis.${line.basis}`))}
            {row(t('commissions.lines.base'), formatAmount(line.baseMinorUnits))}
            {row(t('commissions.lines.target'), line.targetMinorUnits === null ? '—' : formatAmount(line.targetMinorUnits))}
            {row(t('commissions.lines.achievement'), line.achievementPercent === null ? '—' : `${line.achievementPercent}%`)}
            {row(t('commissions.lines.rate'), `${line.rate}%`)}
            {row(t('commissions.lines.computed'), formatAmount(line.computedMinorUnits))}
            {line.adjustmentMinorUnits !== '0' ? row(`${t('commissions.lines.adjustment')} — ${line.adjustmentNote ?? ''}`, formatAmount(line.adjustmentMinorUnits)) : null}
            {row(`${t('commissions.lines.commission')} (${sheet.currency})`, formatAmount(line.commissionMinorUnits), true)}
            {line.warnings.length ? <p className="mt-2 text-xs text-warning">{line.warnings.map((w) => t(`commissions.warnings.${w}`)).join('، ')}</p> : null}
            {line.employeeName ? <p className="mt-2 text-xs text-muted-foreground">{t('commissions.lines.employee', { name: line.employeeName })}</p> : null}
            {canEdit ? (
              <div className="mt-4 grid gap-2 rounded-lg border p-3">
                <Label htmlFor="cl-adjust">{t('commissions.lines.adjustment')}</Label>
                <Input id="cl-adjust" dir="ltr" inputMode="decimal" value={form.adjustment} onChange={(e) => setForm({ ...form, adjustment: e.target.value })} />
                <Label htmlFor="cl-note">{t('commissions.lines.adjustmentNote')}</Label>
                <Input id="cl-note" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
                <p className="text-xs text-muted-foreground">{t('commissions.lines.adjustmentHint')}</p>
                <div className="flex justify-end">
                  <Button size="sm" onClick={save} disabled={!valid || act.isPending}>
                    {t('common.save')}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="grid content-start gap-2">
            <p className="font-medium">{t('commissions.lines.documents', { count: line.documentCount })}</p>
            <div className="max-h-80 overflow-auto rounded-lg border">
              <table className="w-full text-xs">
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td className="p-3 text-muted-foreground">{t('common.loading')}</td>
                    </tr>
                  ) : (documents ?? []).length === 0 ? (
                    <tr>
                      <td className="p-3 text-muted-foreground">{t('commissions.lines.noDocuments')}</td>
                    </tr>
                  ) : (
                    (documents ?? []).map((d) => (
                      <tr key={`${d.kind}-${d.id}-${d.invoiceNumber ?? ''}`} className="border-t first:border-t-0">
                        <td className="px-2 py-1.5">
                          <span className="font-medium tabular-nums">{d.number}</span>
                          <span className="ms-1 text-muted-foreground">{t(`commissions.documentKinds.${d.kind}`)}</span>
                          {d.invoiceNumber ? <span className="ms-1 text-muted-foreground tabular-nums">← {d.invoiceNumber}</span> : null}
                          <div className="text-muted-foreground">{d.customerName}</div>
                        </td>
                        <td className="px-2 py-1.5 text-muted-foreground tabular-nums">{d.date}</td>
                        <td className={`px-2 py-1.5 text-end tabular-nums ${d.baseMinorUnits.startsWith('-') ? 'text-destructive' : ''}`}>{formatAmount(d.baseMinorUnits)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PayDialog({ sheet, open, onClose }: { sheet: CommissionSheetDto; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const act = useCommissionSheetAction(sheet.id);
  const unpaid = sheet.lines.filter((l) => l.settlement === 'treasury' && !l.settled && BigInt(l.commissionMinorUnits) > 0n);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [treasuryId, setTreasuryId] = useState<string | null>(null);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const chosen = selected ?? unpaid.map((l) => l.id);
  const total = unpaid.filter((l) => chosen.includes(l.id)).reduce((s, l) => s + BigInt(l.commissionMinorUnits), 0n).toString();

  async function submit() {
    if (!treasuryId || chosen.length === 0) return;
    try {
      await act.mutateAsync({ action: 'pay', input: { treasuryId, date, lineIds: selected === null ? undefined : chosen } });
      toast.success(t('commissions.payments.paid'));
      setSelected(null);
      onClose();
    } catch (err) {
      toast.error(errorText(err, t('common.error')));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('commissions.payments.pay')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1 rounded-lg border p-2 text-sm">
            {unpaid.map((l) => (
              <label key={l.id} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={chosen.includes(l.id)}
                    onChange={(e) => setSelected(e.target.checked ? [...chosen, l.id] : chosen.filter((x) => x !== l.id))}
                  />
                  {l.salesRepName}
                </span>
                <span className="tabular-nums">{formatAmount(l.commissionMinorUnits)}</span>
              </label>
            ))}
          </div>
          <TreasurySelect value={treasuryId} onChange={setTreasuryId} currency={sheet.currency} paymentMethod="cash" label={t('commissions.payments.fromTreasury')} direction="withdraw" />
          <div className="grid gap-1.5">
            <Label htmlFor="cp-date">{t('commissions.payments.date')}</Label>
            <Input id="cp-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <p className="rounded-lg bg-muted px-3 py-2 text-sm">{t('commissions.payments.preview', { count: chosen.length, amount: formatMoney(total, sheet.currency) })}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button onClick={submit} disabled={!treasuryId || chosen.length === 0 || act.isPending}>
              {t('commissions.payments.pay')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
