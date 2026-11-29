import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Skeleton,
  toast,
} from '@erp-platform/ui';

import {
  useBounceCheque,
  useChequeCorrection,
  useChequeHistory,
  useClearIssuedCheque,
  useCollectCheque,
  useUpdateChequeDetails,
  type ChequeCorrectionKind,
} from '../../api/cheques/queries';
import { ApiError } from '../../../../lib/api-client';
import { ChequeActionDialog } from '../../../../components/document/cheque-fields';
import { formatDate } from '../../../../lib/format-date';

export type ChequeActionKind = 'collect' | 'bounce' | 'clear' | ChequeCorrectionKind;

export interface ChequeActionTarget {
  /** The receipt id (received cheque) or the supplier payment id (issued cheque). */
  id: string;
  currency: string;
  chequeNumber: string | null;
  bank?: string | null;
  dueDate?: string | null;
}

/** Corrections (gap #46) ask for a reason; the bounce of an issued cheque is red like a received one's. */
const NEEDS_REASON = new Set<ChequeActionKind>(['undoCollect', 'represent', 'bounceIssued', 'undoClear']);
const DANGER = new Set<ChequeActionKind>(['bounce', 'bounceIssued', 'undoCollect', 'undoClear']);

/**
 * Every cheque action from the cheques screen: collect / bounce (customer cheques), clear (our cheques), and the
 * corrections of gap #46 — undo a collection / clearing, re-present a bounced cheque, bounce an issued one — each in
 * one dialog asking for the date (the bank, for collecting; a reason, for corrections). Plus editing the cheque's
 * number / bank / due date and its history. Render `dialog` once.
 */
export function useChequeActions() {
  const { t } = useTranslation();
  const collect = useCollectCheque();
  const bounce = useBounceCheque();
  const clear = useClearIssuedCheque();
  const correction = useChequeCorrection();
  const [pending, setPending] = useState<{ kind: ChequeActionKind; target: ChequeActionTarget } | null>(null);
  const [editing, setEditing] = useState<{ side: 'received' | 'issued'; target: ChequeActionTarget } | null>(null);
  const [history, setHistory] = useState<{ side: 'received' | 'issued'; target: ChequeActionTarget } | null>(null);

  async function confirm({ date, treasuryId, reason }: { date: string; treasuryId: string | null; reason: string }): Promise<boolean> {
    if (!pending) return false;
    const { kind, target } = pending;
    try {
      if (kind === 'collect') await collect.mutateAsync({ id: target.id, input: { treasuryId: treasuryId!, date } });
      else if (kind === 'bounce') await bounce.mutateAsync({ id: target.id, input: { date } });
      else if (kind === 'clear') await clear.mutateAsync({ id: target.id, input: { date } });
      else await correction.mutateAsync({ kind, id: target.id, input: { date, reason } });
      toast.success(t(`cheques.${kind}Success`));
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
      return false;
    }
  }

  const kind = pending?.kind;
  const number = pending?.target.chequeNumber ?? '';
  const dialog: ReactNode = (
    <>
      <ChequeActionDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        title={kind ? t(`cheques.${kind}Title`, { number }) : ''}
        description={kind ? t(`cheques.${kind}Hint`) : undefined}
        confirmLabel={kind ? t(`cheques.actions.${kind}`) : ''}
        tone={kind && DANGER.has(kind) ? 'danger' : 'default'}
        treasuryCurrency={kind === 'collect' ? pending?.target.currency : undefined}
        askReason={kind ? NEEDS_REASON.has(kind) : false}
        busy={collect.isPending || bounce.isPending || clear.isPending || correction.isPending}
        onConfirm={confirm}
      />
      <ChequeDetailsDialog value={editing} onClose={() => setEditing(null)} />
      <ChequeHistoryDialog value={history} onClose={() => setHistory(null)} />
    </>
  );

  const open = useCallback(
    (actionKind: ChequeActionKind, target: ChequeActionTarget) => setPending({ kind: actionKind, target }),
    [],
  );
  const editDetails = useCallback((side: 'received' | 'issued', target: ChequeActionTarget) => setEditing({ side, target }), []);
  const showHistory = useCallback((side: 'received' | 'issued', target: ChequeActionTarget) => setHistory({ side, target }), []);
  return { open, editDetails, showHistory, dialog };
}

/** Number / bank / due date of a cheque still in hand (received) or outstanding (issued) — gap #46, audited. */
function ChequeDetailsDialog({
  value,
  onClose,
}: {
  value: { side: 'received' | 'issued'; target: ChequeActionTarget } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const update = useUpdateChequeDetails();
  const [number, setNumber] = useState('');
  const [bank, setBank] = useState('');
  const [dueDate, setDueDate] = useState('');

  useEffect(() => {
    if (!value) return;
    setNumber(value.target.chequeNumber ?? '');
    setBank(value.target.bank ?? '');
    setDueDate(value.target.dueDate ?? '');
  }, [value]);

  async function save() {
    if (!value) return;
    if (!number.trim()) {
      toast.error(t('cheques.numberRequired'));
      return;
    }
    if (!dueDate) {
      toast.error(t('cheques.dueDateRequired'));
      return;
    }
    try {
      await update.mutateAsync({
        side: value.side,
        id: value.target.id,
        input: { number: number.trim(), bank: bank.trim() || null, dueDate },
      });
      toast.success(t('cheques.detailsSaved'));
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  return (
    <Dialog open={value !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('cheques.editDetailsTitle', { number: value?.target.chequeNumber ?? '' })}</DialogTitle>
          <DialogDescription>{t('cheques.editDetailsHint')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="cheque-edit-number">{t('cheques.number')}</Label>
            <Input id="cheque-edit-number" dir="ltr" value={number} maxLength={60} onChange={(event) => setNumber(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cheque-edit-bank">{t('cheques.bank')}</Label>
            <Input id="cheque-edit-bank" value={bank} maxLength={120} onChange={(event) => setBank(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cheque-edit-due">{t('cheques.dueDate')}</Label>
            <Input id="cheque-edit-due" type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="button" disabled={update.isPending} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Every step of one cheque, oldest first (migration 0156). */
function ChequeHistoryDialog({
  value,
  onClose,
}: {
  value: { side: 'received' | 'issued'; target: ChequeActionTarget } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { data, isLoading } = useChequeHistory(value?.side ?? 'received', value?.target.id ?? null);

  return (
    <Dialog open={value !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('cheques.historyTitle', { number: value?.target.chequeNumber ?? '' })}</DialogTitle>
        </DialogHeader>
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : !data || data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('cheques.historyEmpty')}</p>
        ) : (
          <ol className="grid gap-2">
            {data.map((step) => (
              <li key={step.id} className="grid gap-1 rounded-md border px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={step.action === 'bounced' || step.action.endsWith('_reversed') ? 'danger' : 'info'}>
                    {t(`cheques.history.${step.action}`)}
                  </Badge>
                  <span className="tabular-nums">{formatDate(step.date)}</span>
                  {step.treasuryName ? <span className="text-muted-foreground">· {step.treasuryName}</span> : null}
                  {step.userName ? <span className="ms-auto text-xs text-muted-foreground">{step.userName}</span> : null}
                </div>
                {step.reason ? <span className="text-muted-foreground">{step.reason}</span> : null}
                {step.details
                  ? Object.entries(step.details as Record<string, { from: string | null; to: string | null }>).map(([field, change]) => (
                      <span key={field} className="text-xs text-muted-foreground">
                        {t(`cheques.historyField.${field}`)}: <span dir="ltr">{change.from ?? '—'}</span> ← <span dir="ltr">{change.to ?? '—'}</span>
                      </span>
                    ))
                  : null}
              </li>
            ))}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
