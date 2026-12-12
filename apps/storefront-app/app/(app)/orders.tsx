import { sfOrderSummarySchema, type SfOrderStatus } from '@erp-platform/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FlatList, Text, View } from 'react-native';
import { z } from 'zod';
import { api } from '../../src/api/api';
import { formatDateTime, formatMoney } from '../../src/lib/format';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, Loading, styles } from '../../src/ui/components';

const STATUS_COLOR: Record<SfOrderStatus, string> = {
  submitted: '#5B6B7C',
  received: '#0F77C8',
  accepted: '#0F77C8',
  partially_delivered: '#B26A00',
  delivered: '#2E7D32',
  invoiced: '#2E7D32',
  cancelled: '#C62828',
  rejected: '#C62828',
};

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
        <View style={styles.card}>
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
        </View>
      )}
    />
  );
}
