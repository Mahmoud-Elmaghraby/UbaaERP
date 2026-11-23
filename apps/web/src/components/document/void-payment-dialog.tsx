import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Textarea,
} from '@erp-platform/ui';

import { todayIso } from '../../lib/format-date';

/**
 * Voiding a posted receipt / supplier payment (migration 0141): a reason (required) and the void
 * date — the day the reversing entry is booked (today by default, never before the payment date).
 */
export function VoidPaymentDialog({
  open,
  onOpenChange,
  number,
  paymentDate,
  description,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  number: string;
  paymentDate: string | null;
  description: string;
  busy: boolean;
  onConfirm: (input: { reason: string; date: string }) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(todayIso());

  useEffect(() => {
    if (open) {
      setReason('');
      setDate(todayIso());
    }
  }, [open]);

  const valid = reason.trim().length >= 3 && Boolean(date) && (!paymentDate || date >= paymentDate.slice(0, 10));

  async function submit() {
    if (!valid) return;
    if (await onConfirm({ reason: reason.trim(), date })) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('payments.void.title', { number })}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="void-payment-reason">{t('payments.void.reason')}</Label>
            <Textarea
              id="void-payment-reason"
              autoFocus
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t('payments.void.reasonPlaceholder')}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="void-payment-date">{t('payments.void.date')}</Label>
            <Input
              id="void-payment-date"
              type="date"
              value={date}
              min={paymentDate?.slice(0, 10)}
              onChange={(event) => setDate(event.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="destructive" disabled={busy || !valid} onClick={() => void submit()}>
            {t('payments.void.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
