import { useTranslation } from 'react-i18next';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@erp-platform/ui';

import { useCustomerGroups } from '../../api/customer-groups/queries';

const NONE = '__none__';

/** Picks a customer group (or none). Only active groups are offered; the current value stays visible. */
export function CustomerGroupSelect({
  value,
  onChange,
  id,
  disabled,
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  id?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { data: groups } = useCustomerGroups();
  const options = (groups ?? []).filter((group) => group.isActive || group.id === value);
  return (
    <Select value={value ?? NONE} onValueChange={(next) => onChange(next === NONE ? null : next)} disabled={disabled}>
      <SelectTrigger id={id} aria-label={t('customerGroups.field')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{t('customerGroups.none')}</SelectItem>
        {options.map((group) => (
          <SelectItem key={group.id} value={group.id}>
            {group.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
