import Ionicons from '@expo/vector-icons/Ionicons';
import { sfOpenInvoiceSchema, sfOrderSchema } from '@erp-platform/contracts';
import { useQuery } from '@tanstack/react-query';
import { Redirect, Stack, router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, View } from 'react-native';
import { z } from 'zod';
import { formatDay } from '../../src/account/account-logic';
import { Text, cairo } from '../../src/ui/text';
import { api } from '../../src/api/api';
import { useSession } from '../../src/auth/session';
import { formatDateTime, formatMoney } from '../../src/lib/format';
import { STATUS_COLOR } from '../../src/orders/status';
import { buildTimeline } from '../../src/orders/timeline';
import { useReorder } from '../../src/orders/use-reorder';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, Loading, styles } from '../../src/ui/components';

export default function OrderScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const status = useSession((s) => s.status);
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => api.get(`/app/v1/orders/${encodeURIComponent(id)}`, { schema: sfOrderSchema }),
    enabled: status === 'signed_in',
  });
  const reorder = useReorder();
  // Read live from the shop's system, only once the order is there (it has the shop's number).
  const invoices = useQuery({
    queryKey: ['order-invoices', id],
    queryFn: () => api.get(`/app/v1/orders/${encodeURIComponent(id)}/invoices`, { schema: z.array(sfOpenInvoiceSchema) }),
    enabled: status === 'signed_in' && !!order.data?.sourceOrderNumber && order.data.status !== 'cancelled' && order.data.status !== 'rejected',
  });

  if (status === 'signed_out') return <Redirect href="/login" />;

  const header = (
    <Stack.Screen
      options={{
        headerShown: true,
        title: order.data?.number ?? '',
        headerStyle: { backgroundColor: theme.colors.primaryDark },
        headerTintColor: '#fff',
        headerTitleAlign: 'center',
        headerTitleStyle: cairo('700'),
      }}
    />
  );

  if (order.isPending) return (<>{header}<Loading /></>);
  if (order.isError)
    return (
      <>
        {header}
        <Centered>
          <ErrorText error={order.error} />
          <Button title={t('app.retry')} onPress={() => order.refetch()} />
        </Centered>
      </>
    );

  const o = order.data;
  const steps = buildTimeline(o.status, o.history);

  return (
    <>
      {header}
      <ScrollView style={{ backgroundColor: theme.colors.background }} contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}>
        <View style={styles.card}>
          <Text style={[styles.title, { color: STATUS_COLOR[o.status] }]}>{t(`orders.status.${o.status}`)}</Text>
          <Text style={styles.muted}>{formatDateTime(o.createdAt)}</Text>
          {o.sourceOrderNumber && <Text style={styles.muted}>{t('orders.sourceNumber', { number: o.sourceOrderNumber })}</Text>}
          <View style={{ marginTop: theme.spacing(2) }}>
            {steps.map((s, i) => {
              const color = s.state === 'stopped' ? theme.colors.danger : s.state === 'todo' ? theme.colors.border : theme.colors.primary;
              return (
                <View key={s.status} style={{ flexDirection: 'row', gap: theme.spacing(3) }}>
                  <View style={{ alignItems: 'center', width: 16 }}>
                    <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: s.state === 'todo' ? theme.colors.surface : color, borderWidth: 2, borderColor: color, marginTop: 3 }} />
                    {i < steps.length - 1 && <View style={{ width: 2, flex: 1, minHeight: 22, backgroundColor: steps[i + 1].state === 'todo' ? theme.colors.border : theme.colors.primary }} />}
                  </View>
                  <View style={{ flex: 1, paddingBottom: theme.spacing(3) }}>
                    <Text style={{ color: s.state === 'todo' ? theme.colors.textMuted : theme.colors.text, fontWeight: s.state === 'current' ? '700' : '500', textAlign: theme.textStart }}>
                      {t(`orders.status.${s.status}`)}
                    </Text>
                    {s.at && <Text style={styles.muted}>{formatDateTime(s.at)}</Text>}
                  </View>
                </View>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          {o.lines.map((l) => (
            <View key={`${l.variantId}:${l.unitId}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing(3), paddingVertical: theme.spacing(1.5), borderBottomWidth: 1, borderBottomColor: theme.colors.background }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.colors.text, fontWeight: '600', textAlign: theme.textStart }}>{l.name}</Text>
                <Text style={styles.muted}>
                  {l.quantity} {l.unitName} × {formatMoney(l.unitPrice)}
                </Text>
              </View>
              <Text style={{ color: theme.colors.primaryDark, fontWeight: '700' }}>{formatMoney(l.lineTotal)}</Text>
            </View>
          ))}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: theme.spacing(2) }}>
            <Text style={{ color: theme.colors.text, fontWeight: '700' }}>{t('cart.total')}</Text>
            <Text style={{ color: theme.colors.primaryDark, fontWeight: '700', fontSize: theme.font.size.lg }}>{formatMoney(o.total)}</Text>
          </View>
          {o.notes && <Text style={[styles.muted, { marginTop: theme.spacing(2) }]}>{t('orders.notes', { notes: o.notes })}</Text>}
        </View>

        {invoices.isSuccess && (
          <View style={[styles.card, { gap: theme.spacing(2) }]}>
            <Text style={styles.title}>{t('invoice.invoices')}</Text>
            {invoices.data.length === 0 ? (
              <Text style={styles.muted}>{t('invoice.notYet')}</Text>
            ) : (
              invoices.data.map((inv) => (
                <Pressable
                  key={inv.id}
                  accessibilityRole="button"
                  accessibilityLabel={t('invoice.open')}
                  onPress={() => router.push(`/invoice/${encodeURIComponent(inv.id)}`)}
                  style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }, pressed && { opacity: 0.6 }]}
                >
                  <Ionicons name="document-text-outline" size={22} color={theme.colors.primary} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.colors.text, fontWeight: '700', textAlign: theme.textStart }}>{inv.number}</Text>
                    {inv.invoiceDate && <Text style={styles.muted}>{formatDay(inv.invoiceDate)}</Text>}
                  </View>
                  <Text style={{ color: theme.colors.primaryDark, fontWeight: '700' }}>{formatMoney(inv.total)}</Text>
                </Pressable>
              ))
            )}
          </View>
        )}

        <ErrorText error={reorder.error} />
        <Button title={t('orders.reorder')} onPress={() => reorder.mutate(o.id)} loading={reorder.isPending} />
      </ScrollView>
    </>
  );
}
