import Ionicons from '@expo/vector-icons/Ionicons';
import { sfOpenInvoiceSchema, type SfAccountContextDto, type SfOpenInvoiceDto } from '@erp-platform/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { z } from 'zod';
import { availableCredit, balanceState, formatDay } from '../../src/account/account-logic';
import { ContactShop } from '../../src/account/contact-shop';
import { versionLabel } from '../../src/account/self-service';
import { api } from '../../src/api/api';
import { useAccountContext, useMe } from '../../src/account/use-account';
import { logout } from '../../src/auth/session';
import { useCart } from '../../src/cart/cart-store';
import { confirm } from '../../src/ui/confirm';
import { formatMoney } from '../../src/lib/format';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, styles } from '../../src/ui/components';
import { Card, MenuRow, Skeleton } from '../../src/ui/kit';
import { Text } from '../../src/ui/text';

const BALANCE_COLOR = { owes: '#FFB4AB', credit: '#9BE29F', settled: '#FFFFFF' } as const;

export default function AccountScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const me = useMe();
  // Financial figures: always fresh from the shop's system when the screen opens or is pulled.
  const context = useAccountContext();
  const invoices = useQuery({
    queryKey: ['account', 'open-invoices'],
    queryFn: () => api.get('/app/v1/account/open-invoices', { schema: z.array(sfOpenInvoiceSchema) }),
    staleTime: 0,
  });
  const refreshing = context.isRefetching || invoices.isRefetching;

  return (
    <ScrollView
      style={{ backgroundColor: theme.colors.background }}
      contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void Promise.all([me.refetch(), context.refetch(), invoices.refetch()])} colors={[theme.colors.primary]} />}
    >
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3) }}>
        <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: theme.colors.primary, fontSize: theme.font.size.xl, fontWeight: '700' }}>{me.data?.name.trim().charAt(0) ?? ''}</Text>
        </View>
        {me.isPending ? (
          <View style={{ flex: 1, gap: theme.spacing(2) }}>
            <Skeleton width="55%" height={18} />
            <Skeleton width="40%" height={12} />
          </View>
        ) : me.isError ? (
          <View style={{ flex: 1 }}>
            <ErrorText error={me.error} />
          </View>
        ) : (
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: theme.colors.text, fontSize: theme.font.size.lg, fontWeight: '700', textAlign: theme.textStart }}>{me.data.name}</Text>
            {me.data.shopName && <Text style={[styles.muted]}>{me.data.shopName}</Text>}
            <Text style={[styles.muted, { writingDirection: 'ltr' }]}>{me.data.phone}</Text>
          </View>
        )}
      </Card>

      <View style={[{ backgroundColor: theme.colors.primaryDark, borderRadius: theme.radius.lg, padding: theme.spacing(4), gap: theme.spacing(2) }, theme.shadow.card]}>
        <Text style={{ color: theme.colors.onDarkMuted, fontSize: theme.font.size.sm, textAlign: theme.textStart }}>{t('account.balanceTitle')}</Text>
        {context.isPending ? (
          <View style={{ gap: theme.spacing(2) }}>
            <Skeleton width="50%" height={28} style={{ opacity: 0.25 }} />
            <Skeleton width="80%" height={14} style={{ opacity: 0.25 }} />
          </View>
        ) : context.isError ? (
          <Retry error={context.error} onRetry={() => context.refetch()} onDark />
        ) : (
          <BalanceBlock context={context.data} />
        )}
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/statement')}
          style={({ pressed }) => ({ marginTop: theme.spacing(1), flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.spacing(2), borderRadius: theme.radius.md, paddingVertical: theme.spacing(2.5), backgroundColor: 'rgba(255,255,255,0.12)', opacity: pressed ? 0.8 : 1 })}
        >
          <Ionicons name="document-text-outline" size={18} color="#fff" />
          <Text style={{ color: '#fff', fontWeight: '700' }}>{t('account.viewStatement')}</Text>
        </Pressable>
      </View>

      <Card>
        <Text style={{ color: theme.colors.text, fontSize: theme.font.size.lg, fontWeight: '700', textAlign: theme.textStart }}>{t('account.openInvoices')}</Text>
        {invoices.isPending ? (
          <View style={{ gap: theme.spacing(3) }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
          </View>
        ) : invoices.isError ? (
          <Retry error={invoices.error} onRetry={() => invoices.refetch()} />
        ) : invoices.data.length === 0 ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(2) }}>
            <Ionicons name="checkmark-circle" size={20} color={theme.colors.success} />
            <Text style={styles.muted}>{t('account.noOpenInvoices')}</Text>
          </View>
        ) : (
          invoices.data.map((inv) => <InvoiceRow key={inv.id} invoice={inv} />)
        )}
      </Card>

      <Card style={{ gap: theme.spacing(1) }}>
        <Text style={{ color: theme.colors.text, fontSize: theme.font.size.lg, fontWeight: '700', textAlign: theme.textStart, marginBottom: theme.spacing(1) }}>{t('contact.title')}</Text>
        <ContactShop />
      </Card>

      <Card style={{ gap: 0, paddingVertical: theme.spacing(1) }}>
        <MenuRow first icon="person-outline" label={t('account.editProfile')} onPress={() => router.push('/account/profile')} />
        <MenuRow icon="key-outline" label={t('account.changePassword')} onPress={() => router.push('/account/password')} />
        <MenuRow icon="shield-checkmark-outline" label={t('account.privacy')} onPress={() => router.push('/privacy')} />
      </Card>

      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={async () => {
          // Signing out empties this phone's cart too (another person may sign in on it): say so first.
          const inCart = useCart.getState().lines.length;
          const message = inCart > 0 ? t('account.logoutConfirmCart', { count: inCart }) : t('account.logoutConfirm');
          if (!(await confirm(message, t('account.logout'), t('app.cancel')))) return;
          setBusy(true);
          try {
            await logout();
            queryClient.clear();
          } finally {
            setBusy(false);
          }
        }}
        style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.spacing(2), paddingVertical: theme.spacing(3.5), borderRadius: theme.radius.md, backgroundColor: theme.colors.dangerBg, opacity: pressed || busy ? 0.7 : 1 }]}
      >
        <Ionicons name="log-out-outline" size={20} color={theme.colors.danger} />
        <Text style={{ color: theme.colors.danger, fontWeight: '700' }}>{t('account.logout')}</Text>
      </Pressable>

      <Pressable accessibilityRole="button" onPress={() => router.push('/account/delete')} style={({ pressed }) => ({ alignSelf: 'center', padding: theme.spacing(2), opacity: pressed ? 0.6 : 1 })}>
        <Text style={{ color: theme.colors.danger, fontSize: theme.font.size.sm, textDecorationLine: 'underline' }}>{t('account.deleteAccount')}</Text>
      </Pressable>
      <Text style={[styles.muted, { textAlign: 'center', fontSize: theme.font.size.xs }]}>
        {t('account.version', { version: versionLabel(Constants.expoConfig?.version, Constants.expoConfig?.android?.versionCode ?? Constants.expoConfig?.ios?.buildNumber) })}
      </Text>
    </ScrollView>
  );
}

function BalanceBlock({ context }: { context: SfAccountContextDto }) {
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
      {context.creditLimit && <Row onDark label={t('account.creditLimit')} value={formatMoney(context.creditLimit)} />}
      {available && <Row onDark label={t('account.availableCredit')} value={formatMoney(available)} strong />}
      {context.minimumOrder && <Row onDark label={t('checkout.minimumOrder')} value={formatMoney(context.minimumOrder)} />}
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

function Retry({ error, onRetry, onDark }: { error: unknown; onRetry: () => void; onDark?: boolean }) {
  const { t } = useTranslation();
  return (
    <View style={{ gap: theme.spacing(2) }}>
      <View style={onDark ? { backgroundColor: '#fff', borderRadius: theme.radius.sm, padding: theme.spacing(2) } : undefined}>
        <ErrorText error={error} />
      </View>
      <Button title={t('app.retry')} variant={onDark ? 'primary' : 'ghost'} onPress={onRetry} />
    </View>
  );
}

function Row({ label, value, strong, onDark }: { label: string; value: string; strong?: boolean; onDark?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={[styles.muted, onDark && { color: theme.colors.onDarkMuted }]}>{label}</Text>
      <Text style={{ color: onDark ? '#fff' : theme.colors.text, fontWeight: strong ? '700' : '400' }}>{value}</Text>
    </View>
  );
}
