import { useFormContext } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useHasFeature,
} from '@erp-platform/ui';

import { useBranches } from '../../../settings/queries';
import { useWarehouses } from '../../api/warehouses/queries';

export const NO_BRANCH = '__none__';

export function BranchField({
  value,
  onChange,
}: {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
}) {
  const { t } = useTranslation();
  const { data: branches } = useBranches();
  return (
    <Select onValueChange={(next) => onChange(next === NO_BRANCH ? null : next)} value={value ?? NO_BRANCH}>
      <FormControl>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
      </FormControl>
      <SelectContent>
        <SelectItem value={NO_BRANCH}>{t('inventory.warehouses.noBranch')}</SelectItem>
        {(branches ?? []).map((branch) => (
          <SelectItem key={branch.id} value={branch.id}>
            {branch.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Migration 0158: a warehouse may be a sales rep's van, loaded from a plain warehouse. Shown only while the
 * «عربيات المناديب» switch is on (a company without vans never sees the choice).
 */
export function VanFields({ warehouseId }: { warehouseId?: string }) {
  const { t } = useTranslation();
  const form = useFormContext<{ kind?: 'standard' | 'van'; loadFromWarehouseId?: string | null }>();
  const kind = form.watch('kind') ?? 'standard';
  const { data: warehouses } = useWarehouses();
  const vansOn = useHasFeature('sales.vans');
  const sources = (warehouses ?? []).filter((w) => w.kind !== 'van' && w.isActive && w.id !== warehouseId);
  if (!vansOn) return null;
  return (
    <>
      <FormField
        control={form.control}
        name="kind"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('inventory.warehouses.kind')}</FormLabel>
            <Select onValueChange={field.onChange} value={field.value ?? 'standard'}>
              <FormControl>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                <SelectItem value="standard">{t('inventory.warehouses.kinds.standard')}</SelectItem>
                <SelectItem value="van">{t('inventory.warehouses.kinds.van')}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t('inventory.warehouses.kindHint')}</p>
            <FormMessage />
          </FormItem>
        )}
      />
      {kind === 'van' ? (
        <FormField
          control={form.control}
          name="loadFromWarehouseId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('inventory.warehouses.loadFrom')}</FormLabel>
              <Select onValueChange={(next) => field.onChange(next === NO_BRANCH ? null : next)} value={field.value ?? NO_BRANCH}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value={NO_BRANCH}>{t('inventory.warehouses.loadFromNone')}</SelectItem>
                  {sources.map((source) => (
                    <SelectItem key={source.id} value={source.id}>
                      {source.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{t('inventory.warehouses.loadFromHint')}</p>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}
    </>
  );
}
