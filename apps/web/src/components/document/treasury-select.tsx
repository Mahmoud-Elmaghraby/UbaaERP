import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@erp-platform/ui';

import { useTreasuryLookup } from '../../features/treasury/api/queries';

/**
 * "Received into / paid from" treasury for a receipt, a payment or a POS
 * session — only treasuries holding the document's currency that the user
 * may use for the money's direction (migration 0155, gap #104: deposit for
 * money coming in, withdraw for money going out). Preselected: the user's own
 * default box (cash documents), else the default of the matching kind in the
 * document's branch, else the company's (gap #101).
 */
export function TreasurySelect({
  value,
  onChange,
  currency,
  paymentMethod,
  label,
  direction = 'deposit',
  branchId,
}: {
  value: string | null | undefined;
  onChange: (treasuryId: string | null) => void;
  currency: string;
  paymentMethod?: string;
  label?: string;
  direction?: 'deposit' | 'withdraw';
  /** The document's branch, when known (POS shift's warehouse…). */
  branchId?: string | null;
}) {
  const { t } = useTranslation();
  const { data } = useTreasuryLookup();
  const treasuries = (data ?? []).filter(
    (treasury) => treasury.currency === currency && (direction === 'deposit' ? treasury.canDeposit : treasury.canWithdraw),
  );

  useEffect(() => {
    if (value && treasuries.some((treasury) => treasury.id === value)) return;
    const wantedKind = !paymentMethod || paymentMethod === 'cash' ? 'cash' : 'bank';
    const inBranch = (treasury: (typeof treasuries)[number]) => !branchId || treasury.branchId === branchId;
    const preferred =
      (wantedKind === 'cash' ? treasuries.find((treasury) => treasury.isMyDefault && inBranch(treasury)) : undefined) ??
      treasuries.find((treasury) => treasury.kind === wantedKind && treasury.isDefault && inBranch(treasury)) ??
      treasuries.find((treasury) => treasury.kind === wantedKind && inBranch(treasury)) ??
      treasuries.find((treasury) => treasury.kind === wantedKind && treasury.isDefault) ??
      treasuries.find((treasury) => treasury.kind === wantedKind) ??
      (wantedKind === 'cash' ? treasuries[0] : undefined);
    const next = preferred?.id ?? null;
    if (next !== (value ?? null)) onChange(next);
  }, [data, currency, paymentMethod, direction, branchId]);

  if (treasuries.length === 0) return null;
  return (
    <div className="grid gap-2">
      <span className="text-sm font-medium">{label ?? t('treasury.select.label')}</span>
      <Select value={value ?? undefined} onValueChange={(next) => onChange(next)}>
        <SelectTrigger>
          <SelectValue placeholder={t('treasury.select.placeholder')} />
        </SelectTrigger>
        <SelectContent>
          {treasuries.map((treasury) => (
            <SelectItem key={treasury.id} value={treasury.id}>
              {treasury.name} — {t(`treasury.kinds.${treasury.kind}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
