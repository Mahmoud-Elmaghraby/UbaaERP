import type { SfItemDto } from '@erp-platform/contracts';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { memo, useMemo, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, ScrollView, TextInput, View } from 'react-native';
import { Text } from '../../src/ui/text';
import { lineKey } from '../../src/cart/cart-logic';
import { useCart } from '../../src/cart/cart-store';
import { matchesQuery } from '../../src/catalog/search';
import { useCatalog } from '../../src/catalog/use-catalog';
import { onlyFavourites } from '../../src/favourites/favourites-logic';
import { useFavourites, useToggleFavourite } from '../../src/favourites/use-favourites';
import { formatMoney } from '../../src/lib/format';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, Loading, Stepper, styles } from '../../src/ui/components';
import { useSuggestedBasket } from '../../src/usual/use-suggested';

export default function CatalogScreen() {
  const { t } = useTranslation();
  const catalog = useCatalog();
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [favouritesOnly, setFavouritesOnly] = useState(false);
  const favourites = useFavourites();
  const favouriteIds = favourites.data?.variantIds;
  const favouriteSet = useMemo(() => new Set(favouriteIds), [favouriteIds]);
  const usual = useSuggestedBasket();
  const usualDue = usual.data?.lines.filter((l) => l.due).length ?? 0;

  const topCategories = useMemo(
    () => (catalog.data?.categories ?? []).filter((c) => c.parentId === null).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'ar')),
    [catalog.data],
  );

  const items = useMemo(() => {
    const all = catalog.data?.items ?? [];
    const childrenOf = new Map<string, string[]>();
    for (const c of catalog.data?.categories ?? []) if (c.parentId) childrenOf.set(c.parentId, [...(childrenOf.get(c.parentId) ?? []), c.id]);
    const inCategory = (id: string | null): boolean => {
      if (!categoryId) return true;
      const stack = [categoryId];
      while (stack.length) {
        const cur = stack.pop()!;
        if (cur === id) return true;
        stack.push(...(childrenOf.get(cur) ?? []));
      }
      return false;
    };
    return (favouritesOnly ? onlyFavourites(all, favouriteIds ?? []) : all)
      .filter((i) => inCategory(i.categoryId) && matchesQuery(i.name, query))
      .sort((a, b) => Number(b.featured) - Number(a.featured) || a.name.localeCompare(b.name, 'ar'));
  }, [catalog.data, categoryId, query, favouritesOnly, favouriteIds]);

  if (catalog.isPending) return <Loading />;
  if (catalog.isError)
    return (
      <Centered>
        <ErrorText error={catalog.error} />
        <Button title={t('app.retry')} onPress={() => catalog.refetch()} />
      </Centered>
    );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={{ padding: theme.spacing(3), gap: theme.spacing(2), backgroundColor: theme.colors.surface }}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('catalog.search')}
          placeholderTextColor={theme.colors.textMuted}
          style={[styles.input, { paddingVertical: theme.spacing(2.5) }]}
          returnKeyType="search"
        />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.spacing(2) }}>
          <Chip label={t('catalog.all')} active={categoryId === null && !favouritesOnly} onPress={() => (setCategoryId(null), setFavouritesOnly(false))} />
          <Chip label={t('catalog.favourites')} icon="heart" active={favouritesOnly} onPress={() => (setCategoryId(null), setFavouritesOnly(true))} />
          {topCategories.map((c) => (
            <Chip key={c.id} label={c.name} active={categoryId === c.id} onPress={() => (setCategoryId(c.id), setFavouritesOnly(false))} />
          ))}
        </ScrollView>
      </View>
      <FlatList
        data={items}
        keyExtractor={(i) => i.variantId}
        renderItem={({ item }) => <ItemRow item={item} favourite={favouriteSet.has(item.variantId)} />}
        ListHeaderComponent={usual.data && usual.data.lines.length > 0 && !favouritesOnly && !query ? <UsualBanner due={usualDue} /> : undefined}
        contentContainerStyle={{ padding: theme.spacing(3), gap: theme.spacing(2) }}
        onRefresh={() => catalog.refetch()}
        refreshing={catalog.isRefetching}
        ListEmptyComponent={
          <Text style={[styles.muted, { textAlign: 'center', marginTop: 40 }]}>
            {t(favouritesOnly && !favouriteIds?.length ? 'catalog.noFavourites' : catalog.data.items.length ? 'catalog.empty' : 'catalog.emptyCatalog')}
          </Text>
        }
      />
    </View>
  );
}

function UsualBanner({ due }: { due: number }) {
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push('/usual')}
      style={[styles.card, { flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3), padding: theme.spacing(3), borderWidth: 1, borderColor: theme.colors.primary }]}
    >
      <Ionicons name="repeat" size={28} color={theme.colors.primary} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.colors.text, fontSize: theme.font.size.md, fontWeight: '700', textAlign: theme.textStart }}>{t('catalog.usualBanner')}</Text>
        <Text style={styles.muted}>{due > 0 ? t('catalog.usualDue', { count: due }) : t('catalog.usualHint')}</Text>
      </View>
      <Ionicons name="chevron-back" size={20} color={theme.colors.textMuted} />
    </Pressable>
  );
}

function Chip(props: { label: string; active: boolean; onPress: () => void; icon?: ComponentProps<typeof Ionicons>['name'] }) {
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: props.active }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.spacing(1),
        paddingHorizontal: theme.spacing(3.5),
        paddingVertical: theme.spacing(1.5),
        borderRadius: 999,
        backgroundColor: props.active ? theme.colors.primary : theme.colors.background,
        borderWidth: 1,
        borderColor: props.active ? theme.colors.primary : theme.colors.border,
      }}
    >
      {props.icon && <Ionicons name={props.icon} size={14} color={props.active ? '#fff' : theme.colors.danger} />}
      <Text style={{ color: props.active ? '#fff' : theme.colors.text, fontSize: theme.font.size.sm, fontWeight: '600' }}>{props.label}</Text>
    </Pressable>
  );
}

const ItemRow = memo(function ItemRow({ item, favourite }: { item: SfItemDto; favourite: boolean }) {
  const toggle = useToggleFavourite();
  const { t } = useTranslation();
  const sellable = item.units.filter((u) => u.price);
  const [unitId, setUnitId] = useState(() => (sellable.find((u) => u.isDefault) ?? sellable[0])?.id ?? null);
  const unit = sellable.find((u) => u.id === unitId) ?? null;
  const quantity = useCart((s) => (unit ? s.lines.find((l) => lineKey(l) === lineKey({ variantId: item.variantId, unitId: unit.id }))?.quantity ?? 0 : 0));
  const change = useCart((s) => s.change);
  const onChange = (delta: number) =>
    unit && change({ itemId: item.id, variantId: item.variantId, unitId: unit.id, name: item.name, unitName: unit.name }, delta);

  return (
    <View style={[styles.card, { flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3), padding: theme.spacing(3) }]}>
      {item.imageUrl ? (
        <Image source={item.imageUrl} style={{ width: 64, height: 64, borderRadius: theme.radius.sm }} contentFit="cover" />
      ) : (
        <View style={{ width: 64, height: 64, borderRadius: theme.radius.sm, backgroundColor: theme.colors.background, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="cube-outline" size={30} color={theme.colors.border} />
        </View>
      )}
      <View style={{ flex: 1, gap: theme.spacing(1) }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing(1) }}>
          <Text style={{ flex: 1, color: theme.colors.text, fontSize: theme.font.size.md, fontWeight: '600', textAlign: theme.textStart }} numberOfLines={2}>
            {item.name}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(favourite ? 'catalog.removeFavourite' : 'catalog.addFavourite')}
            hitSlop={10}
            onPress={() => toggle.mutate({ variantId: item.variantId, on: !favourite })}
          >
            <Ionicons name={favourite ? 'heart' : 'heart-outline'} size={22} color={favourite ? theme.colors.danger : theme.colors.textMuted} />
          </Pressable>
        </View>
        {sellable.length > 1 && (
          <View style={{ flexDirection: 'row', gap: theme.spacing(1.5), flexWrap: 'wrap' }}>
            {sellable.map((u) => (
              <Chip key={u.id} label={u.name} active={u.id === unitId} onPress={() => setUnitId(u.id)} />
            ))}
          </View>
        )}
        {unit?.price ? (
          <Text style={{ color: theme.colors.primaryDark, fontWeight: '700', textAlign: theme.textStart }}>
            {formatMoney(unit.price)}
            {sellable.length === 1 ? <Text style={styles.muted}> / {unit.name}</Text> : null}
          </Text>
        ) : (
          <Text style={styles.muted}>{t('catalog.noPrice')}</Text>
        )}
      </View>
      {unit &&
        (quantity > 0 ? (
          <Stepper quantity={quantity} onChange={onChange} />
        ) : (
          <Pressable onPress={() => onChange(1)} style={{ backgroundColor: theme.colors.primary, borderRadius: theme.radius.md, paddingHorizontal: theme.spacing(4), paddingVertical: theme.spacing(2) }}>
            <Text style={{ color: '#fff', fontWeight: '700' }}>{t('catalog.add')}</Text>
          </Pressable>
        ))}
    </View>
  );
});
