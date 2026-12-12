import { sfQuoteSchema } from '@erp-platform/contracts';
import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { api } from '../api/api';
import { useCart } from '../cart/cart-store';
import { confirm, notify } from '../ui/confirm';

/**
 * Reorder: the server re-quotes the old order at today's prices (orders.service.reorder); the available lines
 * replace the cart and the customer reviews them there before placing anything.
 */
export function useReorder() {
  const { t } = useTranslation();
  return useMutation({
    mutationFn: async (orderId: string) => {
      if (useCart.getState().lines.length > 0 && !(await confirm(t('orders.replaceCart'), t('orders.replace'), t('app.cancel')))) return null;
      return api.post(`/app/v1/orders/${orderId}/reorder`, { schema: sfQuoteSchema });
    },
    onSuccess: (quote) => {
      if (!quote) return;
      useCart.getState().replace(
        quote.lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, unitId: l.unitId, quantity: l.quantity, name: l.name, unitName: l.unitName })),
      );
      if (quote.unavailable.length > 0) notify(t('orders.someUnavailable', { count: quote.unavailable.length }));
      router.navigate('/cart');
    },
  });
}
