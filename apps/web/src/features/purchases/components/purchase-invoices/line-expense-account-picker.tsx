import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasFeature, useHasPermission } from '@erp-platform/ui';

import { FEATURE_KEYS } from '../../../../lib/feature-keys';
import { useVariantLookupMap } from '../../../inventory/api/products/queries';
import { usePostableAccounts } from '../../../accounting/hooks/use-postable-accounts';
import { AccountPicker } from '../../../accounting/components/account-picker';

/**
 * A service line's own expense account on a purchase invoice (migration 0168, accounting review A3): electricity,
 * maintenance, transport or equipment each to its own account. Empty = the item category's account, else the
 * Accounting › Settings default. Shown only for service items (stock items go to inventory on receipt), and only
 * while Accounting is on and the user can see the chart — the server checks the account either way.
 */
export function LineExpenseAccountPicker({
  productVariantId,
  value,
  onChange,
}: {
  productVariantId: string;
  value: string | null | undefined;
  onChange: (accountId: string | null) => void;
}) {
  const { t } = useTranslation();
  const accountingOn = useHasFeature(FEATURE_KEYS.ACCOUNTING);
  const canSeeChart = useHasPermission('accounting.manage');
  const variants = useVariantLookupMap();
  const postable = usePostableAccounts();
  const accounts = useMemo(
    () => postable.filter((account) => account.accountType === 'expense' || account.accountType === 'asset'),
    [postable],
  );
  if (!accountingOn || !canSeeChart || variants.get(productVariantId)?.itemType !== 'service') return null;
  return (
    <div className="flex items-center gap-1">
      <AccountPicker
        value={value ?? null}
        onChange={(accountId) => onChange(accountId)}
        accounts={accounts}
        placeholder={t('purchases.purchaseInvoices.lineExpenseAccountDefault')}
        aria-label={t('purchases.purchaseInvoices.lineExpenseAccount')}
        className="h-8 flex-1 text-xs"
      />
      {value ? (
        <button
          type="button"
          className="px-1 text-xs text-muted-foreground hover:text-foreground"
          aria-label={t('accounting.optionalAccount.clear')}
          title={t('accounting.optionalAccount.clear')}
          onClick={() => onChange(null)}
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
