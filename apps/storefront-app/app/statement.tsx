import { sfStatementSchema, type SfStatementRowDto } from '@erp-platform/contracts';
import { useQuery } from '@tanstack/react-query';
import { Redirect, Stack } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, View } from 'react-native';
import { formatDay, periodRange, STATEMENT_PERIODS, type StatementPeriod } from '../src/account/account-logic';
import { api } from '../src/api/api';
import { useSession } from '../src/auth/session';
import { formatMoney } from '../src/lib/format';
import { theme } from '../src/theme/theme';
import { Button, Centered, ErrorText, Loading, styles } from '../src/ui/components';
import { cairo, Text } from '../src/ui/text';

/** The customer's statement for a period, read live from the shop's system. */
export default function StatementScreen() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const [period, setPeriod] = useState<StatementPeriod>('quarter');
  const range = useMemo(() => periodRange(period, new Date()), [period]);
  const statement = useQuery({
    queryKey: ['account', 'statement', range.from ?? '', range.to ?? ''],
    queryFn: () => {
      const qs = new URLSearchParams(range as Record<string, string>).toString();
      return api.get(`/app/v1/account/statement${qs ? `?${qs}` : ''}`, { schema: sfStatementSchema });
    },
    staleTime: 0,
  });

  if (status === 'signed_out') return <Redirect href="/login" />;

  const header = (
    <Stack.Screen
      options={{
        headerShown: true,
        title: t('statement.title'),
        headerStyle: { backgroundColor: theme.colors.primaryDark },
        headerTintColor: '#fff',
        headerTitleAlign: 'center',
        headerTitleStyle: cairo('700'),
      }}
    />
  );

  const chips = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing(2), padding: theme.spacing(4), paddingBottom: theme.spacing(2) }}>
      {STATEMENT_PERIODS.map((p) => (
        <Pressable
          key={p}
          accessibilityRole="button"
          accessibilityState={{ selected: p === period }}
          onPress={() => setPeriod(p)}
          style={{
            paddingHorizontal: theme.spacing(3),
            paddingVertical: theme.spacing(1.5),
            borderRadius: 999,
            backgroundColor: p === period ? theme.colors.primary : theme.colors.surface,
            borderWidth: 1,
            borderColor: p === period ? theme.colors.primary : theme.colors.border,
          }}
        >
          <Text style={{ color: p === period ? '#fff' : theme.colors.text, fontSize: theme.font.size.sm, fontWeight: '600' }}>{t(`statement.period.${p}`)}</Text>
        </Pressable>
      ))}
    </View>
  );

  let body;
  if (statement.isPending) body = <Loading />;
  else if (statement.isError)
    body = (
      <Centered>
        <ErrorText error={statement.error} />
        <Button title={t('app.retry')} onPress={() => statement.refetch()} />
      </Centered>
    );
  else {
    const s = statement.data;
    body = (
      <FlatList
        data={s.rows}
        keyExtractor={(r, i) => `${r.number}-${i}`}
        contentContainerStyle={{ padding: theme.spacing(4), paddingTop: theme.spacing(2), gap: theme.spacing(2) }}
        refreshing={statement.isRefetching}
        onRefresh={() => void statement.refetch()}
        ListHeaderComponent={<Summary label={t('statement.opening')} value={formatMoney(s.openingBalance)} />}
        ListEmptyComponent={<Text style={[styles.muted, { textAlign: 'center', padding: theme.spacing(4) }]}>{t('statement.empty')}</Text>}
        ListFooterComponent={
          <View style={[styles.card, { gap: theme.spacing(1) }]}>
            <SummaryRow label={t('statement.debit')} value={formatMoney(s.totalDebit)} />
            <SummaryRow label={t('statement.credit')} value={formatMoney(s.totalCredit)} />
            <SummaryRow label={t('statement.closing')} value={formatMoney(s.closingBalance)} strong />
          </View>
        }
        renderItem={({ item }) => <StatementRow row={item} />}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      {header}
      {chips}
      {body}
    </View>
  );
}

function StatementRow({ row }: { row: SfStatementRowDto }) {
  const { t } = useTranslation();
  const isDebit = row.debit.amountMinorUnits !== '0';
  return (
    <View style={[styles.card, { padding: theme.spacing(3), gap: theme.spacing(1) }]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: theme.colors.text, fontWeight: '700' }}>{t(`statement.kind.${row.kind}`)}</Text>
        <Text style={styles.muted}>{formatDay(row.date)}</Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={styles.muted}>{row.number}</Text>
        <Text style={{ color: isDebit ? theme.colors.danger : theme.colors.success, fontWeight: '700' }}>
          {isDebit ? `+ ${formatMoney(row.debit)}` : `− ${formatMoney(row.credit)}`}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={styles.muted}>{t('statement.balance')}</Text>
        <Text style={{ color: theme.colors.text }}>{formatMoney(row.balance)}</Text>
      </View>
    </View>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <View style={[styles.card, { marginBottom: theme.spacing(1) }]}>
      <SummaryRow label={label} value={value} strong />
    </View>
  );
}

function SummaryRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={styles.muted}>{label}</Text>
      <Text style={{ color: theme.colors.text, fontWeight: strong ? '700' : '400' }}>{value}</Text>
    </View>
  );
}
