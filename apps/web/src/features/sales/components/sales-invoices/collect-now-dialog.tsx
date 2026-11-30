import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CollectNowDto, PaymentMethodDto } from '@erp-platform/contracts';
import {
  Button,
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
  toast,
  useHasFeature,
} from '@erp-platform/ui';

import { decimalToMinorUnits, formatMoney, minorUnitsToDecimalString } from '../../../../lib/money';

const METHODS: PaymentMethodDto[] = ['cash', 'bank_transfer', 'card', 'check'];

/**
 * «ترحيل وتحصيل» (migration 0158 design): post the invoice and take the money with it — all of it or part, the rest
 * stays on account. A van sale's cash goes to the van rep's own box; any other sale to the poster's usual box.
 */
export function CollectNowDialog({
  open,
  onOpenChange,
  totalMinorUnits,
  currency,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  totalMinorUnits: string;
  currency: string;
  busy: boolean;
  onConfirm: (collect: CollectNowDto) => void;
}) {
  const { t } = useTranslation();
  const chequesOn = useHasFeature('cheques');
  const [amount, setAmount] = useState(() => minorUnitsToDecimalString(totalMinorUnits));
  const [method, setMethod] = useState<PaymentMethodDto>('cash');
  const [chequeNumber, setChequeNumber] = useState('');
  const [chequeBank, setChequeBank] = useState('');
  const [chequeDueDate, setChequeDueDate] = useState('');
  const methods = METHODS.filter((m) => m !== 'check' || chequesOn);

  function submit() {
    let minor: string;
    try {
      minor = decimalToMinorUnits(amount);
    } catch {
      toast.error(t('collectNow.invalidAmount'));
      return;
    }
    if (BigInt(minor) <= 0n || BigInt(minor) > BigInt(totalMinorUnits)) {
      toast.error(t('collectNow.invalidAmount'));
      return;
    }
    if (method === 'check' && (!chequeNumber.trim() || !chequeDueDate)) {
      toast.error(t('collectNow.chequeRequired'));
      return;
    }
    onConfirm({
      amount: { amountMinorUnits: minor, currency },
      paymentMethod: method,
      ...(method === 'check' ? { cheque: { number: chequeNumber.trim(), bank: chequeBank.trim() || null, dueDate: chequeDueDate } } : {}),
    });
  }

  const rest = (() => {
    try {
      const left = BigInt(totalMinorUnits) - BigInt(decimalToMinorUnits(amount));
      return left > 0n ? left.toString() : null;
    } catch {
      return null;
    }
  })();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('collectNow.title')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {t('collectNow.hint', { total: formatMoney(totalMinorUnits, currency) })}
        </p>
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="collect-amount">{t('collectNow.amount')}</Label>
              <Input id="collect-amount" inputMode="decimal" dir="ltr" className="text-end" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label>{t('collectNow.method')}</Label>
              <Select value={method} onValueChange={(value) => setMethod(value as PaymentMethodDto)}>
                <SelectTrigger aria-label={t('collectNow.method')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {methods.map((m) => (
                    <SelectItem key={m} value={m}>
                      {t(`purchases.supplierPayments.paymentMethodValue.${m}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {method === 'check' ? (
            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="collect-cheque-number">{t('collectNow.chequeNumber')}</Label>
                <Input id="collect-cheque-number" dir="ltr" value={chequeNumber} onChange={(e) => setChequeNumber(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="collect-cheque-bank">{t('collectNow.chequeBank')}</Label>
                <Input id="collect-cheque-bank" value={chequeBank} onChange={(e) => setChequeBank(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="collect-cheque-due">{t('collectNow.chequeDueDate')}</Label>
                <Input id="collect-cheque-due" type="date" value={chequeDueDate} onChange={(e) => setChequeDueDate(e.target.value)} />
              </div>
            </div>
          ) : null}
          {rest ? <p className="text-sm text-muted-foreground">{t('collectNow.restOnAccount', { rest: formatMoney(rest, currency) })}</p> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={submit} disabled={busy}>
              {t('collectNow.confirm')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
