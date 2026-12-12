import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { randomId } from '../auth/secure-token-store';
import { changeQuantity, setQuantity, type CartLine } from './cart-logic';

interface CartState {
  lines: CartLine[];
  /**
   * The Idempotency-Key of the checkout in progress. Kept across retries (and app restarts) so a retry after a
   * lost response returns the first order instead of placing a second one; reset when the cart changes.
   */
  checkoutKey: string | null;
  change: (line: Omit<CartLine, 'quantity'>, delta: number) => void;
  set: (key: string, quantity: number) => void;
  replace: (lines: CartLine[]) => void;
  beginCheckout: () => string;
  clear: () => void;
}

export const useCart = create<CartState>()(
  persist(
    (set, get) => ({
      lines: [],
      checkoutKey: null,
      change: (line, delta) => set((s) => ({ lines: changeQuantity(s.lines, line, delta), checkoutKey: null })),
      set: (key, quantity) => set((s) => ({ lines: setQuantity(s.lines, key, quantity), checkoutKey: null })),
      replace: (lines) => set({ lines, checkoutKey: null }),
      beginCheckout: () => {
        const existing = get().checkoutKey;
        if (existing) return existing;
        const key = randomId();
        set({ checkoutKey: key });
        return key;
      },
      clear: () => set({ lines: [], checkoutKey: null }),
    }),
    { name: 'sf.cart', storage: createJSONStorage(() => AsyncStorage) },
  ),
);

export const cartCount = (lines: CartLine[]) => lines.length;
