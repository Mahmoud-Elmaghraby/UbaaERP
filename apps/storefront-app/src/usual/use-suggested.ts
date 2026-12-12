import { sfSuggestedBasketSchema } from '@erp-platform/contracts';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '../api/api';

/** "Your usual order", from the customer's own past orders; placing an order refreshes it (the cart invalidates ["orders"]). */
export const suggestedBasketQuery = queryOptions({
  queryKey: ['orders', 'suggested'],
  queryFn: () => api.get('/app/v1/orders/suggested', { schema: sfSuggestedBasketSchema }),
  staleTime: 60_000,
});

export const useSuggestedBasket = () => useQuery(suggestedBasketQuery);
