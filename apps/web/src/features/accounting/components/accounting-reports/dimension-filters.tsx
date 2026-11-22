import { useTranslation } from 'react-i18next';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@erp-platform/ui';

import { useActiveCostCenters } from '../../hooks/use-active-cost-centers';
import { useBranches } from '../../../settings/queries';

const ALL = '__all__';

/**
 * Branch + cost-center pickers for a ledger report, kept in the URL (`branch`, `costCenter`).
 * Each picker shows only when there is something to pick (more than one branch / any cost center).
 */
export function DimensionFilters({
  branchId,
  costCenterId,
  onChange,
}: {
  branchId: string | null;
  costCenterId: string | null;
  onChange: (patch: { branch?: string | null; costCenter?: string | null }) => void;
}) {
  const { t } = useTranslation();
  const { data: branches = [] } = useBranches();
  const costCenters = useActiveCostCenters();
  return (
    <>
      {branches.length > 1 ? (
        <label className="grid gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t('branches.label')}</span>
          <Select value={branchId ?? ALL} onValueChange={(v) => onChange({ branch: v === ALL ? null : v })}>
            <SelectTrigger className="h-9 w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t('branches.all')}</SelectItem>
              {branches.map((branch) => (
                <SelectItem key={branch.id} value={branch.id}>
                  {branch.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      ) : null}
      {costCenters.length > 0 ? (
        <label className="grid gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t('accounting.journalEntries.lineCostCenter')}</span>
          <Select value={costCenterId ?? ALL} onValueChange={(v) => onChange({ costCenter: v === ALL ? null : v })}>
            <SelectTrigger className="h-9 w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t('accounting.reports.allCostCenters')}</SelectItem>
              {costCenters.map((center) => (
                <SelectItem key={center.id} value={center.id}>
                  {center.code} — {center.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      ) : null}
    </>
  );
}
