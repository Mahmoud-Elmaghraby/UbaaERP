import { sfQuoteSchema } from '@erp-platform/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api/api';
import { toRequestLines, type CartLine } from './cart-logic';

/** The server prices the cart (the customer's price list); the app never computes a total itself. */
export const useCartQuote = (lines: CartLine[]) =>
  useQuery({
    queryKey: ['quote', toRequestLines(lines)],
    queryFn: () => api.post('/app/v1/orders/quote', { body: { lines: toRequestLines(lines) }, schema: sfQuoteSchema }),
    enabled: lines.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

/** The value once it has stopped changing for `ms` (fast + / − taps send one quote, not one per tap). */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
