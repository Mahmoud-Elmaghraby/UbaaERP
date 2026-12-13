import { sfPasswordSchema, sfPhoneSchema, sfSignupResultSchema, sfSignupSchema } from '@erp-platform/contracts';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { Text, cairo } from '../../src/ui/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../../src/api/api';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Field, styles } from '../../src/ui/components';

/** Open sign-up (owner 2026-12-11): the account waits for the shop to approve and link it; no session is given. */
export default function SignupScreen() {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [shopName, setShopName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (name.trim().length < 2) return setError('auth.nameRequired');
    if (shopName.trim().length < 2) return setError('auth.shopRequired');
    if (!sfPhoneSchema.safeParse(phone).success) return setError('auth.invalidPhone');
    if (!sfPasswordSchema.safeParse(password).success) return setError('auth.passwordTooShort');
    if (password !== confirm) return setError('auth.passwordsDiffer');
    setError(null);
    setBusy(true);
    try {
      const body = sfSignupSchema.parse({ name, shopName, phone, password });
      await api.post('/app/v1/auth/signup', { auth: false, body, schema: sfSignupResultSchema });
      router.replace('/pending');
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
          <Text style={styles.title}>{t('auth.signupTitle')}</Text>
          <Text style={styles.muted}>{t('auth.signupHint')}</Text>
          <Field label={t('auth.name')} value={name} onChangeText={setName} autoComplete="name" />
          <Field label={t('auth.shopName')} value={shopName} onChangeText={setShopName} />
          <Field label={t('auth.phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" />
          <Field label={t('auth.newPassword')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" />
          <Field label={t('auth.confirmPassword')} value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" />
          <Text style={[styles.muted, { textAlign: 'center' }]}>
            {t('auth.privacyAgree')}{' '}
            <Text accessibilityRole="link" onPress={() => router.push('/privacy')} style={{ color: theme.colors.primary, ...cairo('700') }}>
              {t('auth.privacyLink')}
            </Text>
          </Text>
          <ErrorText error={error} />
          <Button title={t('auth.signup')} onPress={submit} loading={busy} disabled={!name || !shopName || !phone || !password} />
          <Button title={t('auth.backToLogin')} variant="ghost" onPress={() => router.replace('/login')} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
