import type { SfOrderSummaryDto } from '@erp-platform/contracts';
import Ionicons from '@expo/vector-icons/Ionicons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, View } from 'react-native';
import { formatDateTime, formatMoney } from '../../src/lib/format';
import { STATUS_COLOR } from '../../src/orders/status';
import { trackerProgress } from '../../src/orders/tracker';
import { useOrderPages } from '../../src/orders/use-orders';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText } from '../../src/ui/components';
import { EmptyState, Skeleton } from '../../src/ui/kit';
import { Text } from '../../src/ui/text';

/** The customer's orders, newest first, 20 at a time as they scroll. */
export default function OrdersScreen() {
  const { t } = useTranslation();
  const pages = useOrderPages();
  const orders = useMemo(() => pages.data?.pages.flatMap((p) => p.orders) ?? [], [pages.data]);

  if (pages.isPending)
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.background, padding: theme.spacing(4), gap: theme.spacing(3) }}>
        {Array.from({ length: 5 }, (_, i) => (
          <OrderCardSkeleton key={i} />
        ))}
      </View>
    );
  if (pages.isError && orders.length === 0)
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.background, padding: theme.spacing(6), gap: theme.spacing(3) }}>
        <ErrorText error={pages.error} />
        <Button title={t('app.retry')} onPress={() => pages.refetch()} />
      </View>
    );

  return (
    <FlashList
      style={{ backgroundColor: theme.colors.background }}
      data={orders}
      keyExtractor={(o) => o.id}
      renderItem={({ item }) => <OrderCard order={item} />}
      contentContainerStyle={{ padding: theme.spacing(4) }}
      ItemSeparatorComponent={() => <View style={{ height: theme.spacing(3) }} />}
      onEndReached={() => pages.hasNextPage && !pages.isFetchingNextPage && void pages.fetchNextPage()}
      onEndReachedThreshold={0.5}
      refreshControl={<RefreshControl refreshing={pages.isRefetching && !pages.isFetchingNextPage} onRefresh={() => void pages.refetch()} colors={[theme.colors.primary]} />}
      ListFooterComponent={pages.isFetchingNextPage ? <View style={{ paddingTop: theme.spacing(3) }}><OrderCardSkeleton /></View> : null}
      ListEmptyComponent={
        <EmptyState icon="receipt-outline" text={t('orders.empty')} action={<Button title={t('cart.browse')} onPress={() => router.navigate('/catalog')} />} />
      }
    />
  );
}

const OrderCard = memo(function OrderCard({ order: o }: { order: SfOrderSummaryDto }) {
  const { t } = useTranslation();
  const color = STATUS_COLOR[o.status];
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push(`/order/${o.id}`)}
      style={({ pressed }) => [{ backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, padding: theme.spacing(4), gap: theme.spacing(2.5), opacity: pressed ? 0.85 : 1 }, theme.shadow.card]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }}>
        <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: color + '1A', alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="receipt-outline" size={20} color={color} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.colors.text, fontWeight: '700', fontSize: theme.font.size.md, textAlign: theme.textStart }}>{o.number}</Text>
          <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.size.xs, textAlign: theme.textStart }}>
            {formatDateTime(o.createdAt)} · {t('orders.items', { count: o.itemCount })}
          </Text>
        </View>
        <View style={{ backgroundColor: color + '1A', borderRadius: theme.radius.pill, paddingHorizontal: theme.spacing(3), paddingVertical: theme.spacing(1) }}>
          <Text style={{ color, fontWeight: '700', fontSize: theme.font.size.xs }}>{t(`orders.status.${o.status}`)}</Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }}>
        <View style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: theme.colors.background, overflow: 'hidden' }}>
          <View style={{ height: 5, width: `${Math.max(6, trackerProgress(o.status) * 100)}%`, backgroundColor: color, borderRadius: 3 }} />
        </View>
        <Text style={{ color: theme.colors.primary, fontWeight: '700', fontSize: theme.font.size.md }}>{formatMoney(o.total)}</Text>
      </View>
    </Pressable>
  );
});

function OrderCardSkeleton() {
  return (
    <View style={[{ backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, padding: theme.spacing(4), gap: theme.spacing(3) }, theme.shadow.card]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }}>
        <Skeleton width={40} height={40} radius={20} />
        <View style={{ flex: 1, gap: theme.spacing(1.5) }}>
          <Skeleton width="40%" height={14} />
          <Skeleton width="65%" height={11} />
        </View>
      </View>
      <Skeleton height={5} />
    </View>
  );
}
