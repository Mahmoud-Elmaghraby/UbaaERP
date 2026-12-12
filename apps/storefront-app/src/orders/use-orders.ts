import { sfOrdersPageSchema } from '@erp-platform/contracts';
import { infiniteQueryOptions, useInfiniteQuery } from '@tanstack/react-query';
import { api } from '../api/api';
import { withQuery } from '../api/with-query';

export const ORDERS_PAGE_SIZE = 20;

/** The customer's orders, newest first, a page at a time. Under ['orders'], so placing an order refreshes it. */
export const ordersPagesQuery = infiniteQueryOptions({
  queryKey: ['orders', 'list'],
  queryFn: ({ pageParam }) => api.get(withQuery('/app/v1/orders', { cursor: pageParam, limit: ORDERS_PAGE_SIZE }), { schema: sfOrdersPageSchema }),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (last) => last.nextCursor ?? undefined,
  staleTime: 60_000,
});

export const useOrderPages = () => useInfiniteQuery(ordersPagesQuery);
