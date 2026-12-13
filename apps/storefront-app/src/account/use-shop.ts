import { sfShopInfoSchema } from '@erp-platform/contracts';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '../api/api';

/** How to reach the shop and its privacy policy; no sign-in needed (also used before signing in). */
export const shopInfoQuery = queryOptions({
  queryKey: ['shop-info'],
  queryFn: () => api.get('/app/v1/shop', { auth: false, schema: sfShopInfoSchema }),
  staleTime: 60 * 60_000,
});
export const useShopInfo = () => useQuery(shopInfoQuery);
