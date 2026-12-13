import type { SfItemDto } from '@erp-platform/contracts';

type Unit = SfItemDto['units'][number];

/** The units this customer can buy the item in (a price for them). */
export const sellableUnits = (item: SfItemDto): Unit[] => item.units.filter((u) => u.price);

/**
 * The unit a product card shows. The grid reuses a card for another item as it scrolls or filters, so a unit the
 * customer picked counts only for the item it was picked on; otherwise the default (else the first) sellable unit.
 */
export function chosenUnit(item: SfItemDto, picked: { variantId: string; unitId: string } | null): Unit | null {
  const sellable = sellableUnits(item);
  const own = picked?.variantId === item.variantId ? sellable.find((u) => u.id === picked.unitId) : undefined;
  return own ?? sellable.find((u) => u.isDefault) ?? sellable[0] ?? null;
}
