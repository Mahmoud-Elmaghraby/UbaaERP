import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TreasuryDto } from '@erp-platform/contracts';
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, Label, toast } from '@erp-platform/ui';

import { useCustodyToLoan } from '../api/queries';
import { decimalToMinorUnits, formatAmount, minorUnitsToDecimalString } from '../../../lib/money';
import { todayIso } from '../../../lib/format-date';
import { ApiError } from '../../../lib/api-client';

/** Next month as YYYY-MM. */
function nextMonth(): string {
  const d = new Date();
  d.setMonth(d.getMonth() + 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * What the custody holder kept (not returned, no receipts) becomes a loan deducted from his salary
 * in one or more installments: Dr employee advances / Cr custody, and the payroll takes it back.
 */
export function CustodyToLoanDialog({ custody, onClose }: { custody: TreasuryDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const toLoan = useCustodyToLoan();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayIso());
  const [firstMonth, setFirstMonth] = useState(nextMonth());
  const [installments, setInstallments] = useState('1');

  useEffect(() => {
    if (!custody) return;
    setAmount(minorUnitsToDecimalString(custody.balance.amountMinorUnits));
    setDate(todayIso());
    setFirstMonth(nextMonth());
    setInstallments('1');
  }, [custody]);

  async function submit() {
    if (!custody) return;
    let minor: string;
    try {
      minor = decimalToMinorUnits(amount);
      if (!/^[1-9]\d*$/.test(minor)) throw new Error('not positive');
    } catch {
      toast.error(t('treasury.form.invalidAmount'));
      return;
    }
    try {
      const loan = await toLoan.mutateAsync({
        treasuryId: custody.id,
        date,
        amountMinorUnits: minor,
        installmentCount: Math.max(1, Number(installments) || 1),
        firstMonth,
      });
      toast.success(t('treasury.custody.toLoanDone', { number: loan.number }));
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  return (
    <Dialog open={custody !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('treasury.custody.toLoan')}</DialogTitle>
        </DialogHeader>
        {custody ? (
          <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">
              {t('treasury.custody.toLoanHint', {
                name: custody.employeeName ?? '',
                balance: formatAmount(custody.balance.amountMinorUnits),
                currency: custody.currency,
              })}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>{t('treasury.custody.amount')}</Label>
                <Input inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label>{t('treasury.custody.date')}</Label>
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label>{t('treasury.custody.firstMonth')}</Label>
                <Input type="month" value={firstMonth} onChange={(e) => setFirstMonth(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label>{t('treasury.custody.installments')}</Label>
                <Input
                  inputMode="numeric"
                  dir="ltr"
                  value={installments}
                  onChange={(e) => setInstallments(e.target.value.replace(/\D/g, '').slice(0, 3))}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button onClick={submit} disabled={toLoan.isPending || !amount || !date || !firstMonth}>
                {t('treasury.custody.toLoanConfirm')}
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
