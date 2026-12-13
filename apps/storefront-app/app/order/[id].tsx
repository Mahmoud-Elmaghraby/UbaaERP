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
import { formatDateTime, formatMoney, formatShortDate } from '../../src/lib/format';
import { STATUS_COLOR } from '../../src/orders/status';
import { TRACKER_STEPS, trackerPosition, trackerTimes } from '../../src/orders/tracker';
import { useReorder } from '../../src/orders/use-reorder';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, styles } from '../../src/ui/components';
import { Card, Skeleton } from '../../src/ui/kit';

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

  if (order.isPending)
    return (
      <>
        {header}
        <View style={{ flex: 1, backgroundColor: theme.colors.background, padding: theme.spacing(4), gap: theme.spacing(3) }}>
          <Skeleton height={150} radius={theme.radius.lg} />
          <Skeleton height={220} radius={theme.radius.lg} />
        </View>
      </>
    );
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
  const position = trackerPosition(o.status);
  const times = trackerTimes(o.history);
  const color = STATUS_COLOR[o.status];
  const invoiceList = invoices.data ?? [];

  return (
    <>
      {header}
      <ScrollView style={{ backgroundColor: theme.colors.background }} contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3), paddingBottom: theme.spacing(8) }}>
        <Card style={{ gap: theme.spacing(3) }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing(2) }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color, fontSize: theme.font.size.xl, fontWeight: '700', textAlign: theme.textStart }}>{t(`orders.status.${o.status}`)}</Text>
              <Text style={styles.muted}>{formatDateTime(o.createdAt)}</Text>
              {o.sourceOrderNumber && <Text style={styles.muted}>{t('orders.sourceNumber', { number: o.sourceOrderNumber })}</Text>}
            </View>
            <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: color + '1A', alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name={position.stopped ? 'close-circle-outline' : position.step === 3 ? 'checkmark-done-circle-outline' : 'time-outline'} size={28} color={color} />
            </View>
          </View>
          {position.stopped ? (
            <View style={{ backgroundColor: theme.colors.dangerBg, borderRadius: theme.radius.md, padding: theme.spacing(3) }}>
              <Text style={{ color: theme.colors.danger, textAlign: theme.textStart }}>{t(o.status === 'rejected' ? 'orders.rejectedHint' : 'orders.cancelledHint')}</Text>
            </View>
          ) : (
            <Tracker step={position.step} times={times} />
          )}
        </Card>

        <Card>
          <Text style={{ color: theme.colors.text, fontSize: theme.font.size.md, fontWeight: '700', textAlign: theme.textStart }}>{t('orders.lines', { count: o.lines.length })}</Text>
          {o.lines.map((l) => (
            <View key={`${l.variantId}:${l.unitId}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing(3), paddingVertical: theme.spacing(2), borderTopWidth: 1, borderTopColor: theme.colors.background }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.colors.text, fontWeight: '600', textAlign: theme.textStart }}>{l.name}</Text>
                <Text style={styles.muted}>
                  {l.quantity} {l.unitName} × {formatMoney(l.unitPrice)}
                </Text>
              </View>
              <Text style={{ color: theme.colors.text, fontWeight: '700' }}>{formatMoney(l.lineTotal)}</Text>
            </View>
          ))}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: theme.spacing(3) }}>
            <Text style={{ color: theme.colors.text, fontWeight: '700', fontSize: theme.font.size.md }}>{t('cart.total')}</Text>
            <Text style={{ color: theme.colors.primary, fontWeight: '700', fontSize: theme.font.size.xl }}>{formatMoney(o.total)}</Text>
          </View>
          {o.notes && <Text style={[styles.muted, { marginTop: theme.spacing(1) }]}>{t('orders.notes', { notes: o.notes })}</Text>}
        </Card>

        {invoiceList.length > 1 && (
          <Card>
            <Text style={{ color: theme.colors.text, fontSize: theme.font.size.md, fontWeight: '700', textAlign: theme.textStart }}>{t('invoice.invoices')}</Text>
            {invoiceList.map((inv) => (
              <Pressable
                key={inv.id}
                accessibilityRole="button"
                accessibilityLabel={t('invoice.open')}
                onPress={() => router.push(`/invoice/${encodeURIComponent(inv.id)}`)}
                style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3), paddingVertical: theme.spacing(1.5) }, pressed && { opacity: 0.6 }]}
              >
                <Ionicons name="document-text-outline" size={22} color={theme.colors.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.colors.text, fontWeight: '700', textAlign: theme.textStart }}>{inv.number}</Text>
                  {inv.invoiceDate && <Text style={styles.muted}>{formatDay(inv.invoiceDate)}</Text>}
                </View>
                <Text style={{ color: theme.colors.primaryDark, fontWeight: '700' }}>{formatMoney(inv.total)}</Text>
              </Pressable>
            ))}
          </Card>
        )}
        {invoices.isSuccess && invoiceList.length === 0 && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(2), paddingHorizontal: theme.spacing(1) }}>
            <Ionicons name="information-circle-outline" size={18} color={theme.colors.textMuted} />
            <Text style={[styles.muted, { flex: 1 }]}>{t('invoice.notYet')}</Text>
          </View>
        )}

        <ErrorText error={reorder.error} />
        <View style={{ flexDirection: 'row', gap: theme.spacing(3) }}>
          {invoiceList.length > 0 && (
            <View style={{ flex: 1 }}>
              <Button title={t('invoice.title')} variant="outline" onPress={() => router.push(`/invoice/${encodeURIComponent(invoiceList[0].id)}`)} />
            </View>
          )}
          <View style={{ flex: 1 }}>
            <Button title={t('orders.reorderShort')} onPress={() => reorder.mutate(o.id)} loading={reorder.isPending} />
          </View>
        </View>
      </ScrollView>
    </>
  );
}

/** Sent → received → being prepared → delivered, with a bar filled up to where the order is. */
function Tracker({ step, times }: { step: number; times: (Date | null)[] }) {
  const { t } = useTranslation();
  const last = TRACKER_STEPS.length - 1;
  return (
    <View style={{ paddingTop: theme.spacing(1) }}>
      <View style={{ position: 'absolute', top: theme.spacing(1) + 11, start: '12.5%', end: '12.5%', height: 4, borderRadius: 2, backgroundColor: theme.colors.background }}>
        <View style={{ width: `${(step / last) * 100}%`, height: 4, borderRadius: 2, backgroundColor: theme.colors.primary }} />
      </View>
      <View style={{ flexDirection: 'row' }}>
        {TRACKER_STEPS.map((s, i) => {
          const done = i <= step;
          return (
            <View key={s} style={{ flex: 1, alignItems: 'center', gap: theme.spacing(1) }}>
              <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: done ? theme.colors.primary : theme.colors.surface, borderWidth: 2, borderColor: done ? theme.colors.primary : theme.colors.border, alignItems: 'center', justifyContent: 'center' }}>
                {done && <Ionicons name={i === step && step < last ? 'ellipse' : 'checkmark'} size={i === step && step < last ? 9 : 15} color="#fff" />}
              </View>
              <Text style={{ color: done ? theme.colors.text : theme.colors.textMuted, fontSize: theme.font.size.xs, fontWeight: i === step ? '700' : '400', textAlign: 'center' }}>{t(`orders.tracker.${s}`)}</Text>
              {times[i] && done && <Text style={{ color: theme.colors.textMuted, fontSize: 10, textAlign: 'center' }}>{formatShortDate(times[i])}</Text>}
            </View>
          );
        })}
      </View>
    </View>
  );
}
