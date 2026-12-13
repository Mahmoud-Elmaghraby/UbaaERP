import type { SfAccountContextDto, SfOrderSummaryDto } from '@erp-platform/contracts';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { displayName } from '../../src/account/account-logic';
import { useAccountContext, useMe } from '../../src/account/use-account';
import { CART_BAR_SPACE, CartBar } from '../../src/cart/cart-bar';
import { categoryIcon } from '../../src/catalog/category-icon';
import { ProductCard, ProductCardSkeleton } from '../../src/catalog/product-card';
import { useCatalogPages, useCategories } from '../../src/catalog/use-catalog';
import { useFavourites } from '../../src/favourites/use-favourites';
import { formatMoney } from '../../src/lib/format';
import { STATUS_COLOR } from '../../src/orders/status';
import { trackerProgress } from '../../src/orders/tracker';
import { useOrderPages } from '../../src/orders/use-orders';
import { theme } from '../../src/theme/theme';
import { Card, IconBadge, SectionHeader, Skeleton } from '../../src/ui/kit';
import { Text } from '../../src/ui/text';
import { useSuggestedBasket } from '../../src/usual/use-suggested';

const FAVOURITES_FILTER = { q: '', categoryId: null, favourites: true };
const STRIP_CARD = 156;

/** The first tab: a greeting and search, the usual order, credit and the last order, categories and favourites. */
export default function HomeScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const usual = useSuggestedBasket();
  const context = useAccountContext();
  const orders = useOrderPages();
  const categories = useCategories();
  const favourites = useFavourites();
  const favouriteItems = useCatalogPages(FAVOURITES_FILTER);
  const favouriteSet = useMemo(() => new Set(favourites.data?.variantIds), [favourites.data]);

  const lastOrder = orders.data?.pages[0]?.orders[0] ?? null;
  const topCategories = useMemo(
    () => (categories.data?.categories ?? []).filter((c) => c.parentId === null).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'ar')).slice(0, 8),
    [categories.data],
  );
  const favouriteList = favouriteItems.isPlaceholderData ? [] : (favouriteItems.data?.pages[0]?.items ?? []);
  const refreshing = [usual, context, orders, categories, favouriteItems].some((q) => q.isRefetching);
  const refresh = () => void Promise.all([me.refetch(), usual.refetch(), context.refetch(), orders.refetch(), categories.refetch(), favourites.refetch(), favouriteItems.refetch()]);

  const hour = new Date().getHours();

  return (
    <View style={{ flex: 1 }}>
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.background }}
      contentContainerStyle={{ paddingBottom: CART_BAR_SPACE }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor="#fff" colors={[theme.colors.primary]} />}
    >
      <View style={{ backgroundColor: theme.colors.primaryDark, paddingTop: insets.top + theme.spacing(4), paddingHorizontal: theme.spacing(4), paddingBottom: theme.spacing(12), gap: theme.spacing(3) }}>
        <View>
          <Text style={{ color: theme.colors.onDarkMuted, fontSize: theme.font.size.sm, textAlign: theme.textStart }}>{t(hour < 12 ? 'home.morning' : 'home.evening')}</Text>
          {me.data ? (
            <Text style={{ color: theme.colors.onDark, fontSize: theme.font.size.xl, fontWeight: '700', textAlign: theme.textStart }} numberOfLines={1}>
              {displayName(me.data)}
            </Text>
          ) : (
            <Skeleton height={28} width="60%" style={{ marginTop: 4, opacity: 0.25 }} />
          )}
        </View>
        <Pressable
          accessibilityRole="search"
          onPress={() => router.navigate({ pathname: '/catalog', params: { focus: '1' } })}
          style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(2), backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, paddingHorizontal: theme.spacing(3), height: 46 }}
        >
          <Ionicons name="search" size={20} color={theme.colors.textMuted} />
          <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.size.md }}>{t('catalog.search')}</Text>
        </Pressable>
      </View>

      <View style={{ paddingHorizontal: theme.spacing(4), marginTop: -theme.spacing(8), gap: theme.spacing(3) }}>
        <UsualCard loading={usual.isPending} lines={usual.data?.lines.length ?? 0} due={usual.data?.lines.filter((l) => l.due).length ?? 0} />

        <View style={{ flexDirection: 'row', gap: theme.spacing(3) }}>
          <CreditCard loading={context.isPending} context={context.data} />
          <LastOrderCard loading={orders.isPending} order={lastOrder} />
        </View>

        {(categories.isPending || topCategories.length > 0) && (
          <>
            <SectionHeader title={t('home.categories')} action={t('home.seeAll')} onAction={() => router.navigate('/catalog')} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.spacing(3) }}>
              {categories.isPending
                ? Array.from({ length: 4 }, (_, i) => (
                    <View key={i} style={{ width: '25%', alignItems: 'center', gap: theme.spacing(1.5) }}>
                      <Skeleton width={56} height={56} radius={28} />
                      <Skeleton width={48} height={12} />
                    </View>
                  ))
                : topCategories.map((c) => (
                    <Pressable
                      key={c.id}
                      accessibilityRole="button"
                      onPress={() => router.navigate({ pathname: '/catalog', params: { categoryId: c.id } })}
                      style={({ pressed }) => ({ width: '25%', alignItems: 'center', gap: theme.spacing(1.5), opacity: pressed ? 0.7 : 1 })}
                    >
                      <IconBadge name={categoryIcon(c.name)} size={56} background={theme.colors.surface} />
                      <Text numberOfLines={2} style={{ color: theme.colors.text, fontSize: theme.font.size.xs, fontWeight: '600', lineHeight: 16, textAlign: 'center', paddingHorizontal: 2 }}>
                        {c.name}
                      </Text>
                    </Pressable>
                  ))}
            </View>
          </>
        )}

        <SectionHeader title={t('home.favourites')} action={favouriteList.length > 0 ? t('home.seeAll') : undefined} onAction={() => router.navigate({ pathname: '/catalog', params: { favourites: '1' } })} />
      </View>
      {favouriteItems.isPending ? (
        <View style={{ flexDirection: 'row', gap: theme.spacing(3), paddingHorizontal: theme.spacing(4), paddingTop: theme.spacing(3) }}>
          <ProductCardSkeleton width={STRIP_CARD} />
          <ProductCardSkeleton width={STRIP_CARD} />
        </View>
      ) : favouriteList.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.spacing(3), paddingHorizontal: theme.spacing(4), paddingVertical: theme.spacing(3) }}>
          {favouriteList.map((item) => (
            <ProductCard key={item.variantId} item={item} favourite={favouriteSet.has(item.variantId)} width={STRIP_CARD} />
          ))}
        </ScrollView>
      ) : (
        <View style={{ paddingHorizontal: theme.spacing(4), paddingTop: theme.spacing(3) }}>
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }}>
            <IconBadge name="heart-outline" color={theme.colors.danger} background={theme.colors.dangerBg} />
            <Text style={{ flex: 1, color: theme.colors.textMuted, fontSize: theme.font.size.sm, textAlign: theme.textStart }}>{t('home.noFavourites')}</Text>
          </Card>
        </View>
      )}
    </ScrollView>
    <CartBar />
    </View>
  );
}

function UsualCard({ loading, lines, due }: { loading: boolean; lines: number; due: number }) {
  const { t } = useTranslation();
  if (loading) return <Skeleton height={112} radius={theme.radius.lg} />;
  const hasHistory = lines > 0;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.navigate(hasHistory ? '/usual' : '/catalog')}
      style={({ pressed }) => [
        { backgroundColor: theme.colors.primary, borderRadius: theme.radius.lg, padding: theme.spacing(4), flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3), opacity: pressed ? 0.9 : 1 },
        theme.shadow.card,
      ]}
    >
      <IconBadge name={hasHistory ? 'repeat' : 'storefront-outline'} size={48} color="#fff" background="rgba(255,255,255,0.18)" />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: '#fff', fontSize: theme.font.size.lg, fontWeight: '700', textAlign: theme.textStart }}>{t(hasHistory ? 'catalog.usualBanner' : 'home.firstOrder')}</Text>
        <Text style={{ color: theme.colors.onDarkMuted, fontSize: theme.font.size.sm, textAlign: theme.textStart }}>
          {hasHistory ? (due > 0 ? t('catalog.usualDue', { count: due }) : t('catalog.usualHint')) : t('home.firstOrderHint')}
        </Text>
      </View>
      <View style={{ backgroundColor: '#fff', borderRadius: theme.radius.pill, paddingHorizontal: theme.spacing(3.5), paddingVertical: theme.spacing(1.5) }}>
        <Text style={{ color: theme.colors.primary, fontSize: theme.font.size.sm, fontWeight: '700' }}>{t(hasHistory ? 'home.orderIt' : 'home.browse')}</Text>
      </View>
    </Pressable>
  );
}

function CreditCard({ loading, context }: { loading: boolean; context: SfAccountContextDto | undefined }) {
  const { t } = useTranslation();
  if (loading) return <Skeleton height={104} radius={theme.radius.lg} style={{ flex: 1, width: undefined }} />;
  const available = context?.availableCredit ?? null;
  const negative = available ? BigInt(available.amountMinorUnits) < 0n : false;
  return (
    <Card style={{ flex: 1, gap: theme.spacing(1) }} onPress={() => router.navigate('/account')}>
      <Ionicons name="wallet-outline" size={22} color={theme.colors.primary} />
      <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.size.xs, textAlign: theme.textStart }}>{t(available ? 'account.availableCredit' : 'account.balanceTitle')}</Text>
      <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: negative ? theme.colors.danger : theme.colors.text, fontSize: theme.font.size.lg, fontWeight: '700', textAlign: theme.textStart }}>
        {available ? formatMoney(available) : context ? formatMoney(context.balance) : '—'}
      </Text>
    </Card>
  );
}

function LastOrderCard({ loading, order }: { loading: boolean; order: SfOrderSummaryDto | null }) {
  const { t } = useTranslation();
  if (loading) return <Skeleton height={104} radius={theme.radius.lg} style={{ flex: 1, width: undefined }} />;
  if (!order)
    return (
      <Card style={{ flex: 1, gap: theme.spacing(1) }}>
        <Ionicons name="receipt-outline" size={22} color={theme.colors.primary} />
        <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.size.xs, textAlign: theme.textStart }}>{t('home.lastOrder')}</Text>
        <Text style={{ color: theme.colors.text, fontSize: theme.font.size.sm, fontWeight: '600', textAlign: theme.textStart }}>{t('home.noOrders')}</Text>
      </Card>
    );
  const color = STATUS_COLOR[order.status];
  return (
    <Card style={{ flex: 1, gap: theme.spacing(1) }} onPress={() => router.push(`/order/${order.id}`)}>
      <Ionicons name="receipt-outline" size={22} color={theme.colors.primary} />
      <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.size.xs, textAlign: theme.textStart }}>{t('home.lastOrderNumber', { number: order.number })}</Text>
      <Text style={{ color, fontSize: theme.font.size.md, fontWeight: '700', textAlign: theme.textStart }}>{t(`orders.status.${order.status}`)}</Text>
      <View style={{ height: 5, borderRadius: 3, backgroundColor: theme.colors.background, overflow: 'hidden' }}>
        <View style={{ height: 5, width: `${Math.max(8, trackerProgress(order.status) * 100)}%`, backgroundColor: color, borderRadius: 3 }} />
      </View>
    </Card>
  );
}
