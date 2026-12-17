import { useTranslation } from 'react-i18next';
import type { StockAvailabilityDto } from '@erp-platform/contracts';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@erp-platform/ui';

import { useWarehouses } from '../../../inventory/api/warehouses/queries';

const NONE = '__none__';

/** The warehouse a sales order is delivered from (migration 0173): a confirmed order reserves its rest there. */
export function OrderWarehouseSelect({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { t } = useTranslation();
  const { data: warehouses } = useWarehouses();
  const options = (warehouses ?? []).filter((w) => w.kind === 'standard' && (w.isActive || w.id === value));
  return (
    <Select value={value ?? NONE} onValueChange={(id) => onChange(id === NONE ? null : id)}>
      <SelectTrigger aria-label={t('sales.salesOrders.warehouse')}>
        <SelectValue placeholder={t('documents.selectPlaceholder')} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{t('sales.salesOrders.noWarehouse')}</SelectItem>
        {options.map((w) => (
          <SelectItem key={w.id} value={w.id}>
            {w.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** «On hand · reserved · available» under an order line, base units. */
export function LineAvailability({ entry }: { entry: StockAvailabilityDto | undefined }) {
  const { t } = useTranslation();
  if (!entry) return null;
  const fmt = (n: number) => Number(n.toFixed(4)).toString();
  return (
    <p className={`text-xs ${entry.available <= 0 ? 'text-danger' : 'text-muted-foreground'}`}>
      {t('sales.salesOrders.availability', { onHand: fmt(entry.onHand), reserved: fmt(entry.reserved + entry.pending), available: fmt(entry.available) })}
    </p>
  );
}
