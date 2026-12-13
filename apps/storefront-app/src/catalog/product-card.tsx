import type { SfItemDto } from '@erp-platform/contracts';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';
import { lineKey } from '../cart/cart-logic';
import { useCart } from '../cart/cart-store';
import { useToggleFavourite } from '../favourites/use-favourites';
import { formatMoney } from '../lib/format';
import { theme } from '../theme/theme';
import { Skeleton } from '../ui/kit';
import { Text } from '../ui/text';

/**
 * A product in the grid (and the Home favourites strip): image with the heart on it, name, the customer's price in
 * blue with its unit, and an add button that turns into − / + once the item is in the cart.
 */
export const ProductCard = memo(function ProductCard({ item, favourite, width }: { item: SfItemDto; favourite: boolean; width?: number }) {
  const { t } = useTranslation();
  const toggle = useToggleFavourite();
  const sellable = item.units.filter((u) => u.price);
  const [unitId, setUnitId] = useState(() => (sellable.find((u) => u.isDefault) ?? sellable[0])?.id ?? null);
  const unit = sellable.find((u) => u.id === unitId) ?? null;
  const quantity = useCart((s) => (unit ? (s.lines.find((l) => lineKey(l) === lineKey({ variantId: item.variantId, unitId: unit.id }))?.quantity ?? 0) : 0));
  const change = useCart((s) => s.change);
  const onChange = (delta: number) => unit && change({ itemId: item.id, variantId: item.variantId, unitId: unit.id, name: item.name, unitName: unit.name }, delta);

  return (
    <View style={[{ width, flex: width ? undefined : 1, backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, overflow: 'hidden' }, theme.shadow.card]}>
      <View style={{ aspectRatio: 1.15, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
        {item.imageUrl ? (
          <Image source={item.imageUrl} recyclingKey={item.variantId} transition={120} contentFit="cover" style={{ width: '100%', height: '100%' }} accessibilityIgnoresInvertColors />
        ) : (
          <Ionicons name="cube-outline" size={40} color="#B9CDE2" />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(favourite ? 'catalog.removeFavourite' : 'catalog.addFavourite')}
          hitSlop={8}
          onPress={() => toggle.mutate({ variantId: item.variantId, on: !favourite })}
          style={{ position: 'absolute', top: theme.spacing(2), start: theme.spacing(2), width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.92)', alignItems: 'center', justifyContent: 'center' }}
        >
          <Ionicons name={favourite ? 'heart' : 'heart-outline'} size={18} color={favourite ? theme.colors.danger : theme.colors.textMuted} />
        </Pressable>
        {item.featured && (
          <View style={{ position: 'absolute', top: theme.spacing(2), end: theme.spacing(2), backgroundColor: theme.colors.primaryDark, borderRadius: theme.radius.pill, paddingHorizontal: theme.spacing(2), paddingVertical: 1 }}>
            <Text style={{ color: '#fff', fontSize: theme.font.size.xs, fontWeight: '600' }}>{t('catalog.featured')}</Text>
          </View>
        )}
      </View>

      <View style={{ padding: theme.spacing(2.5), gap: theme.spacing(1.5), flex: 1 }}>
        <Text numberOfLines={2} style={{ color: theme.colors.text, fontSize: theme.font.size.sm, fontWeight: '600', lineHeight: 20, minHeight: 40, textAlign: theme.textStart }}>
          {item.name}
        </Text>
        {sellable.length > 1 && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing(1) }}>
            {sellable.map((u) => {
              const active = u.id === unitId;
              return (
                <Pressable
                  key={u.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setUnitId(u.id)}
                  style={{ paddingHorizontal: theme.spacing(2), paddingVertical: 2, borderRadius: theme.radius.pill, borderWidth: 1, borderColor: active ? theme.colors.primary : theme.colors.border, backgroundColor: active ? theme.colors.primarySoft : 'transparent' }}
                >
                  <Text style={{ fontSize: theme.font.size.xs, color: active ? theme.colors.primary : theme.colors.textMuted, fontWeight: '600' }}>{u.name}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {unit?.price && (
          <View style={{ gap: 0 }}>
            <Text style={{ color: theme.colors.primary, fontSize: theme.font.size.md, fontWeight: '700', textAlign: theme.textStart }}>{formatMoney(unit.price)}</Text>
            <Text numberOfLines={1} style={{ color: theme.colors.textMuted, fontSize: theme.font.size.xs, textAlign: theme.textStart }}>
              {unit.factor > 1 ? t('catalog.unitWithFactor', { unit: unit.name, factor: unit.factor }) : unit.name}
            </Text>
          </View>
        )}
        <View style={{ flex: 1 }} />
        {unit &&
          (quantity > 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: theme.colors.primarySoft, borderRadius: theme.radius.md, height: 36 }}>
              <StepButton icon="add" label={t('catalog.more')} onPress={() => onChange(1)} />
              <Text style={{ color: theme.colors.primaryDark, fontSize: theme.font.size.md, fontWeight: '700' }}>{quantity}</Text>
              <StepButton icon={quantity === 1 ? 'trash-outline' : 'remove'} label={t('catalog.less')} onPress={() => onChange(-1)} />
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => onChange(1)}
              style={({ pressed }) => ({ height: 36, borderRadius: theme.radius.md, backgroundColor: theme.colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.spacing(1), opacity: pressed ? 0.8 : 1 })}
            >
              <Ionicons name="add" size={18} color="#fff" />
              <Text style={{ color: '#fff', fontSize: theme.font.size.sm, fontWeight: '700' }}>{t('catalog.add')}</Text>
            </Pressable>
          ))}
      </View>
    </View>
  );
});

function StepButton(props: { icon: 'add' | 'remove' | 'trash-outline'; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} hitSlop={6} onPress={props.onPress} style={{ width: 40, height: 36, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={props.icon} size={18} color={theme.colors.primary} />
    </Pressable>
  );
}

/** The card's shape while its page loads. */
export function ProductCardSkeleton({ width }: { width?: number }) {
  return (
    <View style={[{ width, flex: width ? undefined : 1, backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, overflow: 'hidden' }, theme.shadow.card]}>
      <Skeleton height={0} radius={0} style={{ height: undefined, aspectRatio: 1.15 }} />
      <View style={{ padding: theme.spacing(2.5), gap: theme.spacing(2) }}>
        <Skeleton height={14} width="90%" />
        <Skeleton height={14} width="60%" />
        <Skeleton height={18} width="45%" />
        <Skeleton height={36} radius={theme.radius.md} />
      </View>
    </View>
  );
}
