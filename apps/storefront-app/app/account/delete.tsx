import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { deleteAccount, useSession } from '../../src/auth/session';
import { theme } from '../../src/theme/theme';
import { ErrorText, Field, styles } from '../../src/ui/components';
import { confirm } from '../../src/ui/confirm';
import { Card } from '../../src/ui/kit';
import { StackHeader } from '../../src/ui/stack-header';
import { Text } from '../../src/ui/text';

function Bullets({ title, items, icon, color }: { title: string; items: string[]; icon: 'close-circle' | 'checkmark-circle'; color: string }) {
  return (
    <Card style={{ gap: theme.spacing(2) }}>
      <Text style={{ color: theme.colors.text, fontWeight: '700', textAlign: theme.textStart }}>{title}</Text>
      {items.map((item) => (
        <View key={item} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing(2) }}>
          <Ionicons name={icon} size={18} color={color} />
          <Text style={[styles.muted, { flex: 1, color: theme.colors.text }]}>{item}</Text>
        </View>
      ))}
    </Card>
  );
}

/**
 * Delete the account (Google Play / App Store rule; owner 2026-12-13): says plainly what goes and what the shop keeps,
 * asks for the password, then asks once more.
 */
export default function DeleteAccountScreen() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!(await confirm(t('deleteAccount.confirm'), t('deleteAccount.confirmOk'), t('app.cancel')))) return;
    setError(null);
    setBusy(true);
    try {
      await deleteAccount(password);
      queryClient.clear();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  if (status === 'signed_out') return <Redirect href="/login" />;
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <StackHeader title={t('deleteAccount.title')} />
      <ScrollView contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(2), backgroundColor: theme.colors.dangerBg, borderRadius: theme.radius.md, padding: theme.spacing(3) }}>
          <Ionicons name="warning" size={22} color={theme.colors.danger} />
          <Text style={{ flex: 1, color: theme.colors.danger, fontWeight: '700', textAlign: theme.textStart }}>{t('deleteAccount.warning')}</Text>
        </View>
        <Bullets title={t('deleteAccount.removedTitle')} icon="close-circle" color={theme.colors.danger} items={[t('deleteAccount.removed1'), t('deleteAccount.removed2'), t('deleteAccount.removed3')]} />
        <Bullets title={t('deleteAccount.keptTitle')} icon="checkmark-circle" color={theme.colors.success} items={[t('deleteAccount.kept1'), t('deleteAccount.kept2')]} />
        <Text style={styles.muted}>{t('deleteAccount.again')}</Text>
        <Field label={t('deleteAccount.password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
        <ErrorText error={error} />
        <Pressable
          accessibilityRole="button"
          disabled={!password || busy}
          onPress={() => void submit()}
          style={({ pressed }) => ({
            alignItems: 'center',
            paddingVertical: theme.spacing(3.5),
            borderRadius: theme.radius.md,
            backgroundColor: theme.colors.danger,
            opacity: !password || busy ? 0.5 : pressed ? 0.8 : 1,
          })}
        >
          <Text style={{ color: '#fff', fontWeight: '700' }}>{t('deleteAccount.submit')}</Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
