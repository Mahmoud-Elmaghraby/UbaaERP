import type { SfItemDto } from '@erp-platform/contracts';
import Ionicons from '@expo/vector-icons/Ionicons';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CART_BAR_SPACE, CartBar } from '../../src/cart/cart-bar';
import { useSettled } from '../../src/cart/use-quote';
import { ProductCard, ProductCardSkeleton } from '../../src/catalog/product-card';
import { useCatalogPages, useCategories, type CatalogFilter } from '../../src/catalog/use-catalog';
import { useFavourites } from '../../src/favourites/use-favourites';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText } from '../../src/ui/components';
import { EmptyState, Pill } from '../../src/ui/kit';
import { cairo } from '../../src/ui/text';

const GAP = theme.spacing(3);

/**
 * The catalogue as a 2-column grid, a page at a time: the server searches and filters, the list asks for the next
 * page as the customer nears the end. Home can open it on a category, on favourites, or with the search focused.
 */
export default function CatalogScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ categoryId?: string; favourites?: string; focus?: string }>();
  const searchRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [favourites, setFavourites] = useState(false);

  // Opened from Home: take the request once, then clear it so the same tile works again next time.
  useEffect(() => {
    if (!params.categoryId && !params.favourites && !params.focus) return;
    if (params.categoryId) {
      setCategoryId(params.categoryId);
      setFavourites(false);
    }
    if (params.favourites) {
      setCategoryId(null);
      setFavourites(true);
    }
    if (params.focus) setTimeout(() => searchRef.current?.focus(), 150);
    router.setParams({ categoryId: undefined, favourites: undefined, focus: undefined });
  }, [params.categoryId, params.favourites, params.focus]);

  const q = useSettled(query.trim(), 300);
  const filter: CatalogFilter = useMemo(() => ({ q, categoryId, favourites }), [q, categoryId, favourites]);
  const pages = useCatalogPages(filter);
  const listRef = useRef<FlashListRef<SfItemDto>>(null);
  // A new search or category starts at the top.
  useEffect(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }), [filter]);
  const items = useMemo(() => pages.data?.pages.flatMap((p) => p.items) ?? [], [pages.data]);
  const favouriteIds = useFavourites().data?.variantIds;
  const favouriteSet = useMemo(() => new Set(favouriteIds), [favouriteIds]);

  const categories = useCategories().data?.categories;
  const topCategories = useMemo(
    () => (categories ?? []).filter((c) => c.parentId === null).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'ar')),
    [categories],
  );
  // A sub-category row under the chips when the chosen category has its own.
  const selectedTop = useMemo(() => {
    let cur = (categories ?? []).find((c) => c.id === categoryId) ?? null;
    while (cur?.parentId) cur = (categories ?? []).find((c) => c.id === cur!.parentId) ?? null;
    return cur;
  }, [categories, categoryId]);
  const subCategories = useMemo(
    () => (selectedTop ? (categories ?? []).filter((c) => c.parentId === selectedTop.id).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'ar')) : []),
    [categories, selectedTop],
  );

  const choose = (id: string | null, favs: boolean) => {
    setCategoryId(id);
    setFavourites(favs);
  };
  const loadMore = useCallback(() => {
    if (pages.hasNextPage && !pages.isFetchingNextPage && !pages.isPlaceholderData) void pages.fetchNextPage();
  }, [pages]);
  const renderItem = useCallback(
    ({ item }: { item: SfItemDto }) => (
      <View style={{ flex: 1, paddingHorizontal: GAP / 2, paddingBottom: GAP }}>
        <ProductCard item={item} favourite={favouriteSet.has(item.variantId)} />
      </View>
    ),
    [favouriteSet],
  );

  const showSkeleton = pages.isPending || (pages.isPlaceholderData && items.length === 0);

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={{ backgroundColor: theme.colors.primaryDark, paddingTop: insets.top + theme.spacing(3), paddingBottom: theme.spacing(3), gap: theme.spacing(3) }}>
        <View style={{ marginHorizontal: theme.spacing(4), flexDirection: 'row', alignItems: 'center', gap: theme.spacing(2), backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, paddingHorizontal: theme.spacing(3), height: 46 }}>
          <Ionicons name="search" size={20} color={theme.colors.textMuted} />
          <TextInput
            ref={searchRef}
            value={query}
            onChangeText={setQuery}
            placeholder={t('catalog.search')}
            placeholderTextColor={theme.colors.textMuted}
            returnKeyType="search"
            style={{ flex: 1, fontSize: theme.font.size.md, color: theme.colors.text, textAlign: 'right', paddingVertical: 0, ...cairo('400') }}
          />
          {query.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel={t('catalog.clearSearch')} hitSlop={10} onPress={() => setQuery('')}>
              <Ionicons name="close-circle" size={20} color={theme.colors.textMuted} />
            </Pressable>
          )}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.spacing(2), paddingHorizontal: theme.spacing(4) }}>
          <Pill onDark label={t('catalog.all')} active={categoryId === null && !favourites} onPress={() => choose(null, false)} />
          <Pill onDark label={t('catalog.favourites')} icon="heart" iconColor={favourites ? theme.colors.danger : '#FF8A8A'} active={favourites} onPress={() => choose(null, true)} />
          {topCategories.map((c) => (
            <Pill onDark key={c.id} label={c.name} active={selectedTop?.id === c.id} onPress={() => choose(c.id, false)} />
          ))}
        </ScrollView>
      </View>
      {subCategories.length > 0 && selectedTop && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: theme.spacing(2), paddingHorizontal: theme.spacing(4), paddingVertical: theme.spacing(2.5) }}>
          <Pill label={t('catalog.allOf', { name: selectedTop.name })} active={categoryId === selectedTop.id} onPress={() => choose(selectedTop.id, false)} />
          {subCategories.map((c) => (
            <Pill key={c.id} label={c.name} active={categoryId === c.id} onPress={() => choose(c.id, false)} />
          ))}
        </ScrollView>
      )}

      {pages.isError && items.length === 0 ? (
        <View style={{ padding: theme.spacing(6), gap: theme.spacing(3) }}>
          <ErrorText error={pages.error} />
          <Button title={t('app.retry')} onPress={() => pages.refetch()} />
        </View>
      ) : showSkeleton ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', padding: GAP / 2, paddingTop: GAP }}>
          {Array.from({ length: 6 }, (_, i) => (
            <View key={i} style={{ width: '50%', paddingHorizontal: GAP / 2, paddingBottom: GAP }}>
              <ProductCardSkeleton />
            </View>
          ))}
        </View>
      ) : (
        <FlashList
          ref={listRef}
          data={items}
          numColumns={2}
          keyExtractor={(i) => i.variantId}
          renderItem={renderItem}
          extraData={favouriteSet}
          onEndReached={loadMore}
          onEndReachedThreshold={0.6}
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingHorizontal: GAP / 2, paddingTop: GAP, paddingBottom: CART_BAR_SPACE }}
          style={{ opacity: pages.isPlaceholderData ? 0.55 : 1 }}
          refreshControl={<RefreshControl refreshing={pages.isRefetching && !pages.isFetchingNextPage && !pages.isPlaceholderData} onRefresh={() => void pages.refetch()} colors={[theme.colors.primary]} />}
          ListFooterComponent={
            pages.isFetchingNextPage ? (
              <View style={{ flexDirection: 'row' }}>
                {[0, 1].map((i) => (
                  <View key={i} style={{ flex: 1, paddingHorizontal: GAP / 2 }}>
                    <ProductCardSkeleton />
                  </View>
                ))}
              </View>
            ) : null
          }
          ListEmptyComponent={
            <EmptyState
              icon={favourites ? 'heart-outline' : q ? 'search-outline' : 'cube-outline'}
              text={t(favourites ? 'catalog.noFavourites' : q || categoryId ? 'catalog.empty' : 'catalog.emptyCatalog')}
            />
          }
        />
      )}
      <CartBar />
    </View>
  );
}
