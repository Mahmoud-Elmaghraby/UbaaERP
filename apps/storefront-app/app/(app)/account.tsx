import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import { Text } from '../../src/ui/text';
import { api } from '../../src/api/api';
import { logout, meSchema } from '../../src/auth/session';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Loading, styles } from '../../src/ui/components';

export default function AccountScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get('/app/v1/me', { schema: meSchema }) });
  const [busy, setBusy] = useState(false);

  if (me.isPending) return <Loading />;

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }} contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}>
      {me.isError ? (
        <ErrorText error={me.error} />
      ) : (
        <View style={styles.card}>
          <Text style={styles.title}>{me.data.name}</Text>
          {me.data.shopName && <Row label={t('account.shop')} value={me.data.shopName} />}
          <Row label={t('account.phone')} value={me.data.phone} />
        </View>
      )}
      <View style={[styles.card, { alignItems: 'center' }]}>
        <Text style={styles.muted}>{t('account.statementSoon')}</Text>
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

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={styles.muted}>{label}</Text>
      <Text style={{ color: theme.colors.text }}>{value}</Text>
    </View>
  );
}
