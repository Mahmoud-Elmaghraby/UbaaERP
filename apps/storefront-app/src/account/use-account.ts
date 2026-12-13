import { sfAccountContextSchema } from '@erp-platform/contracts';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '../api/api';
import { meSchema } from '../auth/session';

export const meQuery = queryOptions({ queryKey: ['me'], queryFn: () => api.get('/app/v1/me', { schema: meSchema }), staleTime: 10 * 60_000 });
export const useMe = () => useQuery(meQuery);

/** Financial figures: always re-read from the shop's system when a screen showing them opens (cached ones show meanwhile). */
export const accountContextQuery = queryOptions({
  queryKey: ['account', 'context'],
  queryFn: () => api.get('/app/v1/account/context', { schema: sfAccountContextSchema }),
  staleTime: 0,
});
export const useAccountContext = () => useQuery(accountContextQuery);
