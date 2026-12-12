import { sfAccountContextSchema, sfOpenInvoiceSchema, type SfOpenInvoiceDto } from '@erp-platform/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { z } from 'zod';
import { availableCredit, balanceState, formatDay } from '../../src/account/account-logic';
import { api } from '../../src/api/api';
import { logout, meSchema } from '../../src/auth/session';
import { formatMoney } from '../../src/lib/format';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Loading, styles } from '../../src/ui/components';
import { Text } from '../../src/ui/text';

const BALANCE_COLOR = { owes: theme.colors.danger, credit: theme.colors.success, settled: theme.colors.text } as const;

export default function AccountScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get('/app/v1/me', { schema: meSchema }) });
  // Financial figures: always fresh from the shop's system when the screen opens or is pulled.
  const context = useQuery({ queryKey: ['account', 'context'], queryFn: () => api.get('/app/v1/account/context', { schema: sfAccountContextSchema }), staleTime: 0 });
  const invoices = useQuery({
    queryKey: ['account', 'open-invoices'],
    queryFn: () => api.get('/app/v1/account/open-invoices', { schema: z.array(sfOpenInvoiceSchema) }),
    staleTime: 0,
  });
  const [busy, setBusy] = useState(false);

  if (me.isPending) return <Loading />;
  const refreshing = context.isRefetching || invoices.isRefetching;

  return (
    <ScrollView
      style={{ backgroundColor: theme.colors.background }}
      contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void Promise.all([context.refetch(), invoices.refetch()])} />}
    >
      {me.isError ? (
        <ErrorText error={me.error} />
      ) : (
        <View style={styles.card}>
          <Text style={styles.title}>{me.data.name}</Text>
          {me.data.shopName && <Row label={t('account.shop')} value={me.data.shopName} />}
          <Row label={t('account.phone')} value={me.data.phone} />
        </View>
      )}

      <View style={styles.card}>
        <Text style={[styles.muted, { fontSize: theme.font.size.md }]}>{t('account.balanceTitle')}</Text>
        {context.isPending ? (
          <Loading />
        ) : context.isError ? (
          <Retry error={context.error} onRetry={() => context.refetch()} />
        ) : (
          <BalanceBlock context={context.data} />
        )}
        <Button title={t('account.viewStatement')} variant="ghost" onPress={() => router.push('/statement')} />
      </View>

      <View style={styles.card}>
        <Text style={[styles.title, { fontSize: theme.font.size.lg }]}>{t('account.openInvoices')}</Text>
        {invoices.isPending ? (
          <Loading />
        ) : invoices.isError ? (
          <Retry error={invoices.error} onRetry={() => invoices.refetch()} />
        ) : invoices.data.length === 0 ? (
          <Text style={styles.muted}>{t('account.noOpenInvoices')}</Text>
        ) : (
          invoices.data.map((inv) => <InvoiceRow key={inv.id} invoice={inv} />)
        )}
      </View>

      <Button
        title={t('account.logout')}
        variant="ghost"
        loading={busy}
        onPress={async () => {
          setBusy(true);
          await logout();
          queryClient.clear();
        }}
      />
    </ScrollView>
  );
}

function BalanceBlock({ context }: { context: z.infer<typeof sfAccountContextSchema> }) {
  const { t } = useTranslation();
  const { state, amount } = balanceState(context.balance);
  const available = availableCredit(context.availableCredit);
  return (
    <View style={{ gap: theme.spacing(2) }}>
      {state === 'settled' ? (
        <Text style={{ color: BALANCE_COLOR.settled, fontSize: theme.font.size.lg, fontWeight: '700', textAlign: theme.textStart }}>{t('account.settled')}</Text>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: theme.spacing(2) }}>
          <Text style={{ color: BALANCE_COLOR[state], fontSize: theme.font.size.md, fontWeight: '600' }}>{t(`account.${state}`)}</Text>
          <Text style={{ color: BALANCE_COLOR[state], fontSize: theme.font.size.xl, fontWeight: '700' }}>{formatMoney(amount)}</Text>
        </View>
      )}
      {context.creditLimit && <Row label={t('account.creditLimit')} value={formatMoney(context.creditLimit)} />}
      {available && <Row label={t('account.availableCredit')} value={formatMoney(available)} strong />}
      {context.minimumOrder && <Row label={t('checkout.minimumOrder')} value={formatMoney(context.minimumOrder)} />}
    </View>
  );
}

function InvoiceRow({ invoice }: { invoice: SfOpenInvoiceDto }) {
  const { t } = useTranslation();
  const overdue = invoice.overdueDays > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('invoice.open')}
      onPress={() => router.push(`/invoice/${encodeURIComponent(invoice.id)}`)}
      style={({ pressed }) => [{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: theme.spacing(2), gap: theme.spacing(1) }, pressed && { opacity: 0.6 }]}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={{ color: theme.colors.text, fontWeight: '700' }}>{invoice.number}</Text>
        <Text style={{ color: theme.colors.primaryDark, fontWeight: '700' }}>{formatMoney(invoice.outstanding)}</Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={styles.muted}>
          {invoice.dueDate ? `${t('account.dueDate')}: ${formatDay(invoice.dueDate)}` : invoice.invoiceDate ? formatDay(invoice.invoiceDate) : ''}
        </Text>
        <Text style={[styles.muted, overdue && { color: theme.colors.danger, fontWeight: '700' }]}>
          {overdue ? t('account.overdue', { count: invoice.overdueDays }) : t('account.notDue')}
        </Text>
      </View>
      {invoice.outstanding.amountMinorUnits !== invoice.total.amountMinorUnits && (
        <Text style={styles.muted}>{t('account.ofTotal', { total: formatMoney(invoice.total) })}</Text>
      )}
    </Pressable>
  );
}

function Retry({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={{ gap: theme.spacing(2) }}>
      <ErrorText error={error} />
      <Button title={t('app.retry')} variant="ghost" onPress={onRetry} />
    </View>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={styles.muted}>{label}</Text>
      <Text style={{ color: theme.colors.text, fontWeight: strong ? '700' : '400' }}>{value}</Text>
    </View>
  );
}
