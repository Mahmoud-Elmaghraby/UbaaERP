import { SF_IDEMPOTENCY_HEADER, sfCartChangedSchema, sfOrderSchema } from '@erp-platform/contracts';
import { registerForPush } from '../../src/notifications/push';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, FlatList, Pressable, TextInput, View } from 'react-native';
import { Text } from '../../src/ui/text';
import { api } from '../../src/api/api';
import { ApiError } from '../../src/api/api-error';
import { lineKey, toRequestLines } from '../../src/cart/cart-logic';
import { CheckoutPanel } from '../../src/cart/checkout-panel';
import { checkoutView } from '../../src/cart/checkout-view';
import { useCart } from '../../src/cart/cart-store';
import { useCartQuote, useSettled } from '../../src/cart/use-quote';
import { formatMoney } from '../../src/lib/format';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, styles } from '../../src/ui/components';
import { confirm, notify } from '../../src/ui/confirm';
import { QuantityStepper } from '../../src/ui/quantity-stepper';

/** Submit refusals answered with a fresh quote (sfCartChangedSchema): shown through the quote, not as an error. */
const HANDLED = new Set(['cart_changed', 'checkout_blocked']);

export default function CartScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { lines, change, set, clear, beginCheckout } = useCart();
  const [notes, setNotes] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  // One quote once the taps stop (shared with the cart bar's), not one per + / −.
  const settled = useSettled(lines, 400);
  const quote = useCartQuote(settled);
  const updating = settled !== lines || quote.isFetching;
  const remove = (line: (typeof lines)[number]) => change(line, -line.quantity);
  const emptyCart = async () => {
    if (await confirm(t('cart.clearConfirm', { count: lines.length }), t('cart.clear'), t('app.cancel'))) clear();
  };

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
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: theme.spacing(3), gap: theme.spacing(2) }}
        ListHeaderComponent={
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.size.sm }}>{t('cartBar.items', { count: lines.length })}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void emptyCart()}
              hitSlop={8}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(1), paddingVertical: theme.spacing(1), opacity: pressed ? 0.6 : 1 })}
            >
              <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
              <Text style={{ color: theme.colors.danger, fontSize: theme.font.size.sm, fontWeight: '700' }}>{t('cart.clear')}</Text>
            </Pressable>
          </View>
        }
        renderItem={({ item: line }) => {
          const q = quoted.get(lineKey(line));
          const gone = unavailable.has(lineKey(line));
          return (
            <View style={[styles.card, { gap: theme.spacing(2) }, gone && { opacity: 0.6 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing(2) }}>
                <Text style={{ flex: 1, color: theme.colors.text, fontWeight: '600', textAlign: theme.textStart }} numberOfLines={2}>
                  {line.name}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('cart.removeItem')}
                  hitSlop={10}
                  onPress={() => remove(line)}
                  style={({ pressed }) => ({ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.dangerBg, opacity: pressed ? 0.6 : 1 })}
                >
                  <Ionicons name="trash-outline" size={17} color={theme.colors.danger} />
                </Pressable>
              </View>
              {gone ? (
                <Text style={styles.error}>{t('cart.unavailable')}</Text>
              ) : (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.muted}>{q ? t('cart.unitPrice', { price: formatMoney(q.unitPrice), unit: line.unitName }) : line.unitName}</Text>
                    {q && <Text style={{ color: theme.colors.primaryDark, fontWeight: '700', textAlign: theme.textStart, opacity: updating ? 0.5 : 1 }}>{formatMoney(q.lineTotal)}</Text>}
                  </View>
                  <QuantityStepper variant="outline" quantity={line.quantity} onChange={(d) => change(line, d)} onSet={(n) => set(lineKey(line), n)} style={{ width: 150 }} />
                </View>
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
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(2) }}>
            {updating && total && <ActivityIndicator size="small" color={theme.colors.textMuted} />}
            <Text style={{ color: theme.colors.primaryDark, fontSize: theme.font.size.xl, fontWeight: '700', opacity: updating && total ? 0.5 : 1 }}>
              {updating && !total ? t('cart.quoting') : total ? formatMoney(total) : '—'}
            </Text>
          </View>
        </View>
        {rules && <CheckoutPanel view={rules} />}
        {notice && <ErrorText error={notice} />}
        {quote.isError && <ErrorText error={quote.error} />}
        {place.isError && !(place.error instanceof ApiError && HANDLED.has(place.error.code)) && <ErrorText error={place.error} />}
        <Button
          title={place.isPending ? t('cart.placing') : updating ? t('cart.updating') : t('cart.placeOrder')}
          onPress={() => place.mutate()}
          loading={place.isPending}
          disabled={!total || updating || (rules?.blocked ?? false) || (quote.data?.lines.length ?? 0) === 0}
        />
      </View>
    </View>
  );
}
