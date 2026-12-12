import { sfPasswordSchema, sfPhoneSchema } from '@erp-platform/contracts';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { Text } from '../../src/ui/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { acceptInvite } from '../../src/auth/session';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Field, styles } from '../../src/ui/components';

export default function InviteScreen() {
  const { t } = useTranslation();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!sfPhoneSchema.safeParse(phone).success) return setError('auth.invalidPhone');
    if (code.trim().length < 6) return setError('auth.codeTooShort');
    if (!sfPasswordSchema.safeParse(password).success) return setError('auth.passwordTooShort');
    if (password !== confirm) return setError('auth.passwordsDiffer');
    setError(null);
    setBusy(true);
    try {
      await acceptInvite(phone, code, password);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: theme.spacing(6), gap: theme.spacing(4) }}>
          <Text style={styles.title}>{t('auth.inviteTitle')}</Text>
          <Text style={styles.muted}>{t('auth.inviteHint')}</Text>
          <Field label={t('auth.phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" />
          <Field label={t('auth.inviteCode')} value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} />
          <Field label={t('auth.newPassword')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" />
          <Field label={t('auth.confirmPassword')} value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" />
          <ErrorText error={error} />
          <Button title={t('auth.activate')} onPress={submit} loading={busy} disabled={!phone || !code || !password} />
          <Button title={t('auth.backToLogin')} variant="ghost" onPress={() => router.replace('/login')} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
