import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ExpiringLotDto,
  StockAvailabilityDto,
  RecordStockMovementDto,
  SetReorderPointDto,
  StockLevelDto,
  StockLotDto,
  StockMovementDto,
} from '@erp-platform/contracts';

import { apiGet, apiPatch, apiPost } from '../../../../lib/api-client';

export interface StockLevelFilters {
  warehouseId?: string;
  locationId?: string;
  productVariantId?: string;
  /** Every variant of one product. */
  productId?: string;
  /** Only levels at or under their reorder point (low stock). */
  belowReorderPoint?: boolean;
}

// `filters` is typed as `object` (not `Record<string, ...>`) on purpose: StockLevelFilters is a
// plain interface without an index signature, and TS will not let an
// interface be passed where a Record<string, V> is expected even though every property matches —
// it demands an explicit index signature. `object` has no such requirement and Object.entries()
// still resolves correctly against it (via its `entries(o: {}): [string, any][]` overload).
function buildStockQuery(filters: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

export function useStockLevels(filters: StockLevelFilters = {}) {
  return useQuery({
    queryKey: ['stock-levels', filters],
    queryFn: () => apiGet<StockLevelDto[]>(`/stock/levels${buildStockQuery(filters)}`),
  });
}

export function useSetReorderPoint() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: SetReorderPointDto }) =>
      apiPatch<StockLevelDto>(`/stock/levels/${id}/reorder-point`, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['stock-levels'] }),
  });
}

/** The movements ledger is server-paged (gap #59) under this key; recording a movement invalidates it. */
export const STOCK_MOVEMENTS_KEY = ['stock-movements'] as const;

export function useRecordStockMovement() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RecordStockMovementDto) =>
      apiPost<StockMovementDto>('/stock/movements', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['stock-levels'] });
      queryClient.invalidateQueries({ queryKey: STOCK_MOVEMENTS_KEY });
      queryClient.invalidateQueries({ queryKey: ['stock-lots'] });
    },
  });
}

export function useStockLots(productVariantId: string | undefined) {
  return useQuery({
    queryKey: ['stock-lots', productVariantId],
    queryFn: () => apiGet<StockLotDto[]>(`/stock/lots?productVariantId=${productVariantId}`),
    enabled: Boolean(productVariantId),
  });
}

/** Near-expiry report — lots on hand expiring within `withinDays` (expired ones included). */
export function useExpiringLots(withinDays: number) {
  return useQuery({
    queryKey: ['stock-expiring-lots', withinDays],
    queryFn: () => apiGet<ExpiringLotDto[]>(`/stock/expiring-lots?withinDays=${withinDays}`),
  });
}

/**
 * Gaps #93 / #35: on hand / reserved by confirmed sales orders / available per item of one warehouse (base units).
 * `excludeOrderId`: the order being edited, so its own reservation isn't taken off.
 */
export function useStockAvailability(warehouseId: string | null | undefined, variantIds: string[], excludeOrderId?: string) {
  const ids = [...new Set(variantIds.filter(Boolean))].sort();
  return useQuery({
    queryKey: ['stock', 'availability', warehouseId, ids, excludeOrderId ?? null],
    queryFn: () =>
      apiGet<StockAvailabilityDto[]>(
        `/stock/availability?warehouseId=${warehouseId}&variantIds=${ids.join(',')}${excludeOrderId ? `&excludeOrderId=${excludeOrderId}` : ''}`,
      ),
    enabled: Boolean(warehouseId) && ids.length > 0,
  });
}
