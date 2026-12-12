import type { QueryClient } from '@tanstack/react-query';
import { ALL_ITEMS, catalogPagesQuery, categoriesQuery } from '../catalog/use-catalog';
import { favouritesQuery } from '../favourites/use-favourites';
import { ordersPagesQuery } from '../orders/use-orders';
import { suggestedBasketQuery } from '../usual/use-suggested';

/**
 * Right after sign-in, fetch what the first screens show, side by side, so each tab opens with its data already
 * there. Failures are ignored here: each screen shows its own error and retry.
 */
export function prefetchFirstScreens(client: QueryClient): void {
  void client.prefetchQuery(categoriesQuery);
  void client.prefetchInfiniteQuery(catalogPagesQuery(ALL_ITEMS));
  void client.prefetchQuery(favouritesQuery);
  void client.prefetchQuery(suggestedBasketQuery);
  void client.prefetchInfiniteQuery(ordersPagesQuery);
}
