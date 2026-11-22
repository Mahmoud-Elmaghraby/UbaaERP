import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useHasFeature, useHasPermission } from '@erp-platform/ui';
import type { AccountType } from '@erp-platform/contracts';

import { FEATURE_KEYS } from '../../../lib/feature-keys';
import { usePostableAccounts } from '../hooks/use-postable-accounts';
import { AccountPicker } from './account-picker';

/**
 * An optional posting account on a record outside Accounting (a product category's revenue /
 * COGS / inventory account, a customer group's receivable account — migration 0135). Only
 * postable leaf accounts of the given types are offered; empty = the Accounting › Settings
 * default. Renders nothing while the Accounting module is off or the user can't see the chart.
 */
export function OptionalAccountField({
  label,
  hint,
  value,
  onChange,
  types,
}: {
  label: string;
  hint?: string;
  value: string | null | undefined;
  onChange: (accountId: string | null) => void;
  types: readonly AccountType[];
}) {
  const { t } = useTranslation();
  const accountingOn = useHasFeature(FEATURE_KEYS.ACCOUNTING);
  const canSeeChart = useHasPermission('accounting.manage');
  const postable = usePostableAccounts();
  const accounts = useMemo(() => postable.filter((a) => types.includes(a.accountType)), [postable, types]);
  if (!accountingOn || !canSeeChart) return null;
  return (
    <div className="grid gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex gap-2">
        <AccountPicker
          value={value ?? null}
          onChange={(accountId) => onChange(accountId)}
          accounts={accounts}
          placeholder={t('accounting.optionalAccount.useDefault')}
          aria-label={label}
          className="flex-1"
        />
        {value ? (
          <Button type="button" variant="outline" onClick={() => onChange(null)}>
            {t('accounting.optionalAccount.clear')}
          </Button>
        ) : null}
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
