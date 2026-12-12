import { SF_IDEMPOTENCY_HEADER, sfCartChangedSchema, sfOrderSchema, sfQuoteSchema } from '@erp-platform/contracts';
import { registerForPush } from '../../src/notifications/push';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, TextInput, View } from 'react-native';
import { Text } from '../../src/ui/text';
import { api } from '../../src/api/api';
import { ApiError } from '../../src/api/api-error';
import { lineKey, toRequestLines } from '../../src/cart/cart-logic';
import { CheckoutPanel } from '../../src/cart/checkout-panel';
import { checkoutView } from '../../src/cart/checkout-view';
import { useCart } from '../../src/cart/cart-store';
import { formatMoney } from '../../src/lib/format';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, Stepper, styles } from '../../src/ui/components';
import { notify } from '../../src/ui/confirm';

/** Submit refusals answered with a fresh quote (sfCartChangedSchema): shown through the quote, not as an error. */
const HANDLED = new Set(['cart_changed', 'checkout_blocked']);

export default function CartScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { lines, change, clear, beginCheckout } = useCart();
  const [notes, setNotes] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  // The server prices the cart (the customer's price list); the app never computes a total itself.
  const quote = useQuery({
    queryKey: ['quote', toRequestLines(lines)],
    queryFn: () => api.post('/app/v1/orders/quote', { body: { lines: toRequestLines(lines) }, schema: sfQuoteSchema }),
    enabled: lines.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const place = useMutation({
    mutationFn: () =>
      api.post('/app/v1/orders', {
        body: { lines: toRequestLines(lines), notes: notes.trim() || null },
        headers: { [SF_IDEMPOTENCY_HEADER]: beginCheckout() },
        schema: sfOrderSchema,
      }),
    onSuccess: (order) => {
      clear();
      setNotes('');
      setNotice(null);
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      notify(t('cart.placed', { number: order.number }));
      // The moment the reason is obvious: "tell me when my order moves".
      void registerForPush(true);
      router.navigate('/orders');
    },
    onError: (err) => {
      // The server re-priced the cart, or its rules refuse it now (balance or settings changed since the quote):
      // show the new quote and let the customer act on it.
      if (err instanceof ApiError && HANDLED.has(err.code) && sfCartChangedSchema.safeParse(err.body).success) {
        setNotice(err.code === 'cart_changed' ? 'cart.pricesChanged' : 'cart.rulesChanged');
        void quote.refetch();
      }
    },
  });

  if (lines.length === 0)
    return (
      <Centered>
        <Text style={styles.muted}>{t('cart.empty')}</Text>
        <Button title={t('cart.browse')} onPress={() => router.navigate('/catalog')} />
      </Centered>
    );

  const quoted = new Map((quote.data?.lines ?? []).map((l) => [lineKey(l), l]));
  const unavailable = new Set((quote.data?.unavailable ?? []).map(lineKey));
  const total = quote.data?.total;
  const rules = quote.data ? checkoutView(quote.data) : null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <FlatList
        data={lines}
        keyExtractor={lineKey}
        contentContainerStyle={{ padding: theme.spacing(3), gap: theme.spacing(2) }}
        renderItem={({ item: line }) => {
          const q = quoted.get(lineKey(line));
          const gone = unavailable.has(lineKey(line));
          return (
            <View style={[styles.card, { flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }, gone && { opacity: 0.6 }]}>
              <View style={{ flex: 1, gap: theme.spacing(1) }}>
                <Text style={{ color: theme.colors.text, fontWeight: '600', textAlign: theme.textStart }} numberOfLines={2}>
                  {line.name}
                </Text>
                <Text style={styles.muted}>
                  {line.unitName}
                  {q ? ` × ${formatMoney(q.unitPrice)}` : ''}
                </Text>
                {gone && <Text style={styles.error}>{t('cart.unavailable')}</Text>}
                {q && <Text style={{ color: theme.colors.primaryDark, fontWeight: '700', textAlign: theme.textStart }}>{formatMoney(q.lineTotal)}</Text>}
              </View>
              {gone ? (
                <Pressable onPress={() => change(line, -line.quantity)}>
                  <Text style={{ color: theme.colors.danger, fontWeight: '700' }}>{t('cart.remove')}</Text>
                </Pressable>
              ) : (
                <Stepper quantity={line.quantity} onChange={(d) => change(line, d)} />
              )}
            </View>
          );
        }}
        ListFooterComponent={
          <TextInput
            value={notes}
            onChangeText={setNotes}
            placeholder={t('cart.notes')}
            placeholderTextColor={theme.colors.textMuted}
            multiline
            maxLength={2000}
            style={[styles.input, { minHeight: 70, marginTop: theme.spacing(2), textAlignVertical: 'top' }]}
          />
        }
      />
      <View style={{ backgroundColor: theme.colors.surface, padding: theme.spacing(4), gap: theme.spacing(2), borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: theme.colors.text, fontSize: theme.font.size.md }}>{t('cart.total')}</Text>
          <Text style={{ color: theme.colors.primaryDark, fontSize: theme.font.size.xl, fontWeight: '700' }}>
            {quote.isFetching && !total ? t('cart.quoting') : total ? formatMoney(total) : '—'}
          </Text>
        </View>
        {rules && <CheckoutPanel view={rules} />}
        {notice && <ErrorText error={notice} />}
        {quote.isError && <ErrorText error={quote.error} />}
        {place.isError && !(place.error instanceof ApiError && HANDLED.has(place.error.code)) && <ErrorText error={place.error} />}
        <Button
          title={place.isPending ? t('cart.placing') : t('cart.placeOrder')}
          onPress={() => place.mutate()}
          loading={place.isPending}
          disabled={!total || quote.isFetching || (rules?.blocked ?? false) || (quote.data?.lines.length ?? 0) === 0}
        />
      </View>
    </View>
  );
}
