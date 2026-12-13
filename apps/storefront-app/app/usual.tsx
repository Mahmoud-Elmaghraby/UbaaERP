import type { SfSuggestedLineDto } from '@erp-platform/contracts';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, router, Stack } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, View } from 'react-native';
import { useSession } from '../src/auth/session';
import { lineKey } from '../src/cart/cart-logic';
import { useCart } from '../src/cart/cart-store';
import { formatMoney } from '../src/lib/format';
import { theme } from '../src/theme/theme';
import { Button, Centered, ErrorText, Loading, styles } from '../src/ui/components';
import { QuantityStepper } from '../src/ui/quantity-stepper';
import { notify } from '../src/ui/confirm';
import { cairo, Text } from '../src/ui/text';
import { useSuggestedBasket } from '../src/usual/use-suggested';
import { addUsualToCart, daysSince } from '../src/usual/usual-logic';

type Pick = { on: boolean; quantity: number };

/** "Your usual order": what the customer keeps buying, from their own past orders; they pick and add to the cart. */
export default function UsualOrderScreen() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const basket = useSuggestedBasket();
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  useEffect(() => {
    if (basket.data) setPicks(Object.fromEntries(basket.data.lines.map((l) => [lineKey(l), { on: true, quantity: l.quantity }])));
  }, [basket.data]);
  const chosen = useMemo(() => (basket.data?.lines ?? []).filter((l) => picks[lineKey(l)]?.on), [basket.data, picks]);
  const hasDue = (basket.data?.lines ?? []).some((l) => l.due);

  if (status === 'signed_out') return <Redirect href="/login" />;

  const header = (
    <Stack.Screen
      options={{
        headerShown: true,
        title: t('usual.title'),
        headerStyle: { backgroundColor: theme.colors.primaryDark },
        headerTintColor: '#fff',
        headerTitleAlign: 'center',
        headerTitleStyle: cairo('700'),
      }}
    />
  );
  if (basket.isPending) return <>{header}<Loading /></>;
  if (basket.isError)
    return (
      <>
        {header}
        <Centered>
          <ErrorText error={basket.error} />
          <Button title={t('app.retry')} onPress={() => basket.refetch()} />
        </Centered>
      </>
    );
  if (basket.data.lines.length === 0)
    return (
      <>
        {header}
        <Centered>
          <Ionicons name="repeat-outline" size={48} color={theme.colors.border} />
          <Text style={[styles.muted, { textAlign: 'center' }]}>{t('usual.empty')}</Text>
        </Centered>
      </>
    );

  const selectWhere = (pred: (l: SfSuggestedLineDto) => boolean) =>
    setPicks((p) => Object.fromEntries(basket.data.lines.map((l) => [lineKey(l), { ...p[lineKey(l)], on: pred(l) }])));

  const add = () => {
    const cart = useCart.getState();
    const r = addUsualToCart(
      cart.lines,
      chosen.map((l) => ({ itemId: l.itemId, variantId: l.variantId, unitId: l.unitId, name: l.name, unitName: l.unitName, quantity: picks[lineKey(l)].quantity })),
    );
    cart.replace(r.lines);
    const parts = [r.added ? t('usual.added', { count: r.added }) : t('usual.nothingNew'), r.alreadyIn && r.added ? t('usual.alreadyIn', { count: r.alreadyIn }) : null];
    notify(parts.filter(Boolean).join('\n'));
    router.navigate('/cart');
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      {header}
      <FlatList
        data={basket.data.lines}
        keyExtractor={lineKey}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: theme.spacing(3), gap: theme.spacing(2), paddingBottom: theme.spacing(6) }}
        onRefresh={() => basket.refetch()}
        refreshing={basket.isRefetching}
        ListHeaderComponent={
          <View style={{ gap: theme.spacing(2), marginBottom: theme.spacing(1) }}>
            <Text style={styles.muted}>{t('usual.intro', { count: basket.data.basedOnOrders })}</Text>
            {hasDue && (
              <View style={{ flexDirection: 'row', gap: theme.spacing(2) }}>
                <SmallChip label={t('usual.selectAll')} onPress={() => selectWhere(() => true)} />
                <SmallChip label={t('usual.selectDue')} onPress={() => selectWhere((l) => l.due)} />
              </View>
            )}
          </View>
        }
        renderItem={({ item }) => {
          const key = lineKey(item);
          const pick = picks[key] ?? { on: true, quantity: item.quantity };
          const ago = daysSince(item.lastOrderedAt, new Date());
          return (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: pick.on }}
              onPress={() => setPicks((p) => ({ ...p, [key]: { ...pick, on: !pick.on } }))}
              style={[styles.card, { flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3), padding: theme.spacing(3), opacity: pick.on ? 1 : 0.6 }]}
            >
              <Ionicons name={pick.on ? 'checkbox' : 'square-outline'} size={24} color={pick.on ? theme.colors.primary : theme.colors.textMuted} />
              <View style={{ flex: 1, gap: theme.spacing(0.5) }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(2), flexWrap: 'wrap' }}>
                  <Text style={{ color: theme.colors.text, fontSize: theme.font.size.md, fontWeight: '600', textAlign: theme.textStart, flexShrink: 1 }} numberOfLines={2}>
                    {item.name}
                  </Text>
                  {item.due && (
                    <View style={{ backgroundColor: theme.colors.primary, borderRadius: 999, paddingHorizontal: theme.spacing(2), paddingVertical: 1 }}>
                      <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>{t('usual.due')}</Text>
                    </View>
                  )}
                </View>
                <Text style={{ color: theme.colors.primaryDark, fontWeight: '700', textAlign: theme.textStart }}>
                  {formatMoney(item.unitPrice)}
                  <Text style={styles.muted}> / {item.unitName}</Text>
                </Text>
                <Text style={styles.muted}>
                  {[item.everyDays ? t('usual.every', { days: item.everyDays }) : t('usual.times', { count: item.timesOrdered }), ago === 0 ? t('usual.lastToday') : t('usual.last', { days: ago })].join(' · ')}
                </Text>
              </View>
              {pick.on && (
                <QuantityStepper
                  variant="outline"
                  quantity={pick.quantity}
                  onChange={(d) => setPicks((p) => ({ ...p, [key]: { on: pick.quantity + d > 0, quantity: Math.max(1, pick.quantity + d) } }))}
                  onSet={(n) => setPicks((p) => ({ ...p, [key]: { on: n > 0, quantity: Math.max(1, n) } }))}
                  style={{ width: 140 }}
                />
              )}
            </Pressable>
          );
        }}
      />
      <View style={{ padding: theme.spacing(3), backgroundColor: theme.colors.surface, borderTopWidth: 1, borderColor: theme.colors.border }}>
        <Button title={t('usual.add', { count: chosen.length })} onPress={add} disabled={chosen.length === 0} />
      </View>
    </View>
  );
}

function SmallChip(props: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={{ paddingHorizontal: theme.spacing(3), paddingVertical: theme.spacing(1.5), borderRadius: 999, borderWidth: 1, borderColor: theme.colors.primary, backgroundColor: theme.colors.surface }}
    >
      <Text style={{ color: theme.colors.primary, fontSize: theme.font.size.sm, fontWeight: '600' }}>{props.label}</Text>
    </Pressable>
  );
}
