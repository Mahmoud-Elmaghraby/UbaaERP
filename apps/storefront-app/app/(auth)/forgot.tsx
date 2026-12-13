import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ContactShop } from '../../src/account/contact-shop';
import { resetProblem } from '../../src/account/self-service';
import { resetPassword } from '../../src/auth/session';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Field, styles } from '../../src/ui/components';
import { Card } from '../../src/ui/kit';
import { Text } from '../../src/ui/text';

/**
 * Forgot password (owner 2026-12-13, no SMS): the shop's staff issue a one-time code from the panel; the customer types
 * it here with a new password and is signed in.
 */
export default function ForgotPasswordScreen() {
  const { t } = useTranslation();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const problem = resetProblem(phone, code, password, confirm);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await resetPassword(phone, code.trim(), password);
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
          <Text style={styles.title}>{t('auth.forgotTitle')}</Text>
          <Text style={styles.muted}>{t('auth.forgotHint')}</Text>
          <Card>
            <Text style={{ color: theme.colors.text, fontWeight: '700', textAlign: theme.textStart }}>{t('contact.title')}</Text>
            <ContactShop />
          </Card>
          <Field label={t('auth.phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" />
          <Field label={t('auth.resetCode')} value={code} onChangeText={setCode} keyboardType="number-pad" autoCorrect={false} autoComplete="one-time-code" />
          <Field label={t('auth.newPassword')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" />
          <Field label={t('auth.confirmPassword')} value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" onSubmitEditing={submit} />
          <ErrorText error={error} />
          <Button title={t('auth.resetSubmit')} onPress={submit} loading={busy} disabled={!phone || !code || !password || !confirm} />
          <Button title={t('auth.backToLogin')} variant="ghost" onPress={() => router.replace('/login')} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
