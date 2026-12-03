import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Label, Textarea } from '@erp-platform/ui';

export interface ConfirmOptions {
  /** Defaults to "تأكيد". */
  title?: string;
  /** Label of the confirming button (defaults to "تأكيد"). */
  confirmLabel?: string;
  /** 'danger' for destructive actions (delete, cancel, reverse…): red button and a warning icon. */
  tone?: 'default' | 'danger';
}

interface Request extends ConfirmOptions {
  message: string;
  /** Asks for a reason too (confirmWithReason): the confirm button waits for one. */
  reasonLabel?: string;
  resolve: (ok: boolean, reason?: string) => void;
}

let show: ((request: Request) => void) | null = null;

/**
 * The app's confirmation prompt — a styled, RTL dialog in place of the
 * browser's window.confirm(). Awaitable from any handler:
 *   if (!(await confirmDialog(t('x.deleteConfirm'), { tone: 'danger' }))) return;
 * Rendered by <ConfirmDialogHost /> (mounted once in AppProviders); without
 * a host (tests) it falls back to window.confirm.
 */
export function confirmDialog(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  if (!show) return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => show!({ ...options, message, resolve }));
}

/**
 * Like confirmDialog, but the user must type a reason (e.g. going past a credit block, W1). Resolves with the
 * reason, or null when they go back. Without a host (tests) it falls back to window.prompt.
 */
export function confirmWithReason(message: string, options: ConfirmOptions & { reasonLabel: string }): Promise<string | null> {
  if (!show) {
    const typed = window.prompt(`${message}\n${options.reasonLabel}`);
    return Promise.resolve(typed?.trim() ? typed.trim() : null);
  }
  return new Promise((resolve) => show!({ ...options, message, resolve: (ok, reason) => resolve(ok && reason ? reason : null) }));
}

export function ConfirmDialogHost() {
  const { t } = useTranslation();
  const [request, setRequest] = useState<Request | null>(null);
  const [reason, setReason] = useState('');
  const confirmRef = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    show = (next) => {
      setReason('');
      setRequest((current) => {
        current?.resolve(false); // a newer prompt replaces an unanswered one
        return next;
      });
    };
    return () => {
      show = null;
    };
  }, []);

  function close(ok: boolean) {
    request?.resolve(ok, reason.trim());
    setRequest(null);
  }

  const needsReason = Boolean(request?.reasonLabel);

  const danger = request?.tone === 'danger';
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && close(false)}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (needsReason ? reasonRef.current : confirmRef.current)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {danger ? <AlertTriangle className="size-5 text-danger" aria-hidden="true" /> : null}
            {request?.title ?? t('common.confirmTitle')}
          </DialogTitle>
          <DialogDescription className="whitespace-pre-line text-sm leading-6 text-foreground">{request?.message}</DialogDescription>
        </DialogHeader>
        {needsReason ? (
          <div className="grid gap-1.5">
            <Label htmlFor="confirm-reason">{request?.reasonLabel}</Label>
            <Textarea id="confirm-reason" ref={reasonRef} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        ) : null}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => close(false)}>
            {t('common.back')}
          </Button>
          <Button ref={confirmRef} variant={danger ? 'destructive' : 'default'} disabled={needsReason && !reason.trim()} onClick={() => close(true)}>
            {request?.confirmLabel ?? t('common.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
