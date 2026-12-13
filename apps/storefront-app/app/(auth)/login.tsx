import { sfPhoneSchema } from '@erp-platform/contracts';
import { Link } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { Text, cairo } from '../../src/ui/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { login } from '../../src/auth/session';
import { readAppConfig } from '../../src/config/app-config';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Field, styles } from '../../src/ui/components';

export default function LoginScreen() {
  const { t } = useTranslation();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!sfPhoneSchema.safeParse(phone).success) return setError('auth.invalidPhone');
    setError(null);
    setBusy(true);
    try {
      await login(phone, password);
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
          <View style={{ gap: theme.spacing(1), marginBottom: theme.spacing(4) }}>
            <Text style={[styles.title, { color: theme.colors.primaryDark, fontSize: 28 }]}>{readAppConfig().name}</Text>
            <Text style={styles.muted}>{t('auth.loginTitle')}</Text>
          </View>
          <Field label={t('auth.phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" />
          <Field label={t('auth.password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" onSubmitEditing={submit} />
          <ErrorText error={error} />
          <Button title={t('auth.login')} onPress={submit} loading={busy} disabled={!phone || !password} />
          <Link href="/forgot" style={{ alignSelf: 'center', color: theme.colors.primary, fontSize: theme.font.size.sm, ...cairo('600') }}>
            {t('auth.forgotLink')}
          </Link>
          <View style={{ alignItems: 'center', gap: theme.spacing(1), marginTop: theme.spacing(4) }}>
            <Text style={styles.muted}>{t('auth.haveInvite')}</Text>
            <Link href="/invite" style={{ color: theme.colors.primary, fontSize: theme.font.size.md, ...cairo('700') }}>
              {t('auth.acceptInvite')}
            </Link>
            <Text style={[styles.muted, { marginTop: theme.spacing(3) }]}>{t('auth.noAccount')}</Text>
            <Link href="/signup" style={{ color: theme.colors.primary, fontSize: theme.font.size.md, ...cairo('700') }}>
              {t('auth.signupLink')}
            </Link>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
