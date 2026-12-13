import { sfUpdateProfileSchema } from '@erp-platform/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Redirect, router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { profileProblem } from '../../src/account/self-service';
import { meQuery, useMe } from '../../src/account/use-account';
import { api } from '../../src/api/api';
import { meSchema, useSession } from '../../src/auth/session';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Field, styles } from '../../src/ui/components';
import { notify } from '../../src/ui/confirm';
import { Card } from '../../src/ui/kit';
import { StackHeader } from '../../src/ui/stack-header';
import { Text } from '../../src/ui/text';

/** Edit the name and shop name; the phone is the sign-in name, so only the shop changes it. */
export default function ProfileScreen() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const queryClient = useQueryClient();
  const me = useMe();
  const [name, setName] = useState('');
  const [shopName, setShopName] = useState('');
  const [problem, setProblem] = useState<unknown>(null);
  useEffect(() => {
    if (me.data) {
      setName(me.data.name);
      setShopName(me.data.shopName ?? '');
    }
  }, [me.data]);
  const save = useMutation({
    mutationFn: () => api.put('/app/v1/me', { body: sfUpdateProfileSchema.parse({ name, shopName }), schema: meSchema }),
    onSuccess: (saved) => {
      queryClient.setQueryData(meQuery.queryKey, saved);
      notify(t('profile.saved'));
      router.back();
    },
    onError: setProblem,
  });

  if (status === 'signed_out') return <Redirect href="/login" />;
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <StackHeader title={t('profile.title')} />
      <ScrollView contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}>
        <Card style={{ gap: theme.spacing(3) }}>
          <Field label={t('auth.name')} value={name} onChangeText={setName} autoComplete="name" />
          <Field label={t('auth.shopName')} value={shopName} onChangeText={setShopName} />
          <Field label={t('auth.phone')} value={me.data?.phone ?? ''} editable={false} style={{ writingDirection: 'ltr', color: theme.colors.textMuted }} />
          <Text style={styles.muted}>{t('profile.phoneHint')}</Text>
        </Card>
        <ErrorText error={problem} />
        <Button
          title={t('profile.save')}
          loading={save.isPending}
          disabled={!me.data}
          onPress={() => {
            const p = profileProblem(name, shopName);
            setProblem(p);
            if (!p) save.mutate();
          }}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
