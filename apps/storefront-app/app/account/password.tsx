import { sfChangePasswordSchema } from '@erp-platform/contracts';
import { useMutation } from '@tanstack/react-query';
import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { changePasswordProblem } from '../../src/account/self-service';
import { api } from '../../src/api/api';
import { useSession } from '../../src/auth/session';
import { theme } from '../../src/theme/theme';
import { Button, ErrorText, Field } from '../../src/ui/components';
import { notify } from '../../src/ui/confirm';
import { Card } from '../../src/ui/kit';
import { StackHeader } from '../../src/ui/stack-header';

/** Change the password with the current one; the server signs out every other phone. */
export default function PasswordScreen() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<unknown>(null);
  const save = useMutation({
    mutationFn: () => api.post('/app/v1/me/password', { body: sfChangePasswordSchema.parse({ currentPassword: current, newPassword: next }) }),
    onSuccess: () => {
      notify(t('profile.passwordChanged'));
      router.back();
    },
    onError: setProblem,
  });
  const submit = () => {
    const p = changePasswordProblem(current, next, confirm);
    setProblem(p);
    if (!p) save.mutate();
  };

  if (status === 'signed_out') return <Redirect href="/login" />;
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <StackHeader title={t('profile.passwordTitle')} />
      <ScrollView contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}>
        <Card style={{ gap: theme.spacing(3) }}>
          <Field label={t('profile.currentPassword')} value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" />
          <Field label={t('auth.newPassword')} value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" />
          <Field label={t('auth.confirmPassword')} value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" onSubmitEditing={submit} />
        </Card>
        <ErrorText error={problem} />
        <Button title={t('profile.passwordSave')} loading={save.isPending} disabled={!current || !next || !confirm} onPress={submit} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
