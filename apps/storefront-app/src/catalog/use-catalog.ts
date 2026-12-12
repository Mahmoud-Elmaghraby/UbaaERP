import { sfCatalogPageSchema, sfCatalogSchema, sfCategoriesSchema } from '@erp-platform/contracts';
import { infiniteQueryOptions, keepPreviousData, queryOptions, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '../api/api';
import { withQuery } from '../api/with-query';

/** The whole catalogue in one call: only for screens not moved to pages yet. */
export const useCatalog = () =>
  useQuery({ queryKey: ['catalog'], queryFn: () => api.get('/app/v1/catalog', { schema: sfCatalogSchema }), staleTime: 5 * 60_000 });

export const categoriesQuery = queryOptions({
  queryKey: ['catalog', 'categories'],
  queryFn: () => api.get('/app/v1/catalog/categories', { schema: sfCategoriesSchema }),
  staleTime: 10 * 60_000,
});

export const useCategories = () => useQuery(categoriesQuery);

export interface CatalogFilter {
  q: string;
  categoryId: string | null;
  favourites: boolean;
}
export const ALL_ITEMS: CatalogFilter = { q: '', categoryId: null, favourites: false };
export const CATALOG_PAGE_SIZE = 30;

/** The catalogue a page at a time, searched and filtered on the server. */
export const catalogPagesQuery = (filter: CatalogFilter) =>
  infiniteQueryOptions({
    queryKey: ['catalog', 'items', filter],
    queryFn: ({ pageParam }) =>
      api.get(
        withQuery('/app/v1/catalog/items', {
          q: filter.q.trim() || undefined,
          categoryId: filter.categoryId ?? undefined,
          favourites: filter.favourites ? 'true' : undefined,
          cursor: pageParam,
          limit: CATALOG_PAGE_SIZE,
        }),
        { schema: sfCatalogPageSchema },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 5 * 60_000,
  });

/** Keeps showing the last list while another filter loads, so switching never flashes empty. */
export const useCatalogPages = (filter: CatalogFilter) => useInfiniteQuery({ ...catalogPagesQuery(filter), placeholderData: keepPreviousData });
