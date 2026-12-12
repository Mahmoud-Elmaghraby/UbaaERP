import { sfOrderSummarySchema } from '@erp-platform/contracts';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, View } from 'react-native';
import { Text } from '../../src/ui/text';
import { z } from 'zod';
import { api } from '../../src/api/api';
import { formatDateTime, formatMoney } from '../../src/lib/format';
import { STATUS_COLOR } from '../../src/orders/status';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, Loading, styles } from '../../src/ui/components';

export default function OrdersScreen() {
  const { t } = useTranslation();
  const orders = useQuery({
    queryKey: ['orders'],
    queryFn: () => api.get('/app/v1/orders', { schema: z.array(sfOrderSummarySchema) }),
  });

  if (orders.isPending) return <Loading />;
  if (orders.isError)
    return (
      <Centered>
        <ErrorText error={orders.error} />
        <Button title={t('app.retry')} onPress={() => orders.refetch()} />
      </Centered>
    );

  return (
    <FlatList
      style={{ backgroundColor: theme.colors.background }}
      data={orders.data}
      keyExtractor={(o) => o.id}
      onRefresh={() => orders.refetch()}
      refreshing={orders.isRefetching}
      contentContainerStyle={{ padding: theme.spacing(3), gap: theme.spacing(2), flexGrow: 1 }}
      ListEmptyComponent={
        <Centered>
          <Text style={styles.muted}>{t('orders.empty')}</Text>
        </Centered>
      }
      renderItem={({ item: o }) => (
        <Pressable onPress={() => router.push(`/order/${o.id}`)} style={({ pressed }) => [styles.card, pressed && { opacity: 0.7 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ color: theme.colors.text, fontWeight: '700', fontSize: theme.font.size.md }}>{o.number}</Text>
            <View style={{ backgroundColor: STATUS_COLOR[o.status] + '1A', borderRadius: 999, paddingHorizontal: theme.spacing(3), paddingVertical: theme.spacing(1) }}>
              <Text style={{ color: STATUS_COLOR[o.status], fontWeight: '700', fontSize: theme.font.size.sm }}>{t(`orders.status.${o.status}`)}</Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={styles.muted}>
              {formatDateTime(o.createdAt)} · {t('orders.items', { count: o.itemCount })}
            </Text>
            <Text style={{ color: theme.colors.primaryDark, fontWeight: '700' }}>{formatMoney(o.total)}</Text>
          </View>
        </Pressable>
      )}
    />
  );
}
