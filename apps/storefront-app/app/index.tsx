import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../src/api/api';
import { ApiError } from '../src/api/api-error';
import { errorKey } from '../src/i18n/i18n';
import { theme } from '../src/theme/theme';

/** Scaffold screen: proves the app reaches its storefront-api. Replaced by the sign-in flow next. */
export default function Index() {
  const { t } = useTranslation();
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get('/health', { auth: false }), retry: false });

  return (
    <View style={styles.screen}>
      {health.isPending && <ActivityIndicator color={theme.colors.primary} />}
      {health.isPending && <Text style={styles.text}>{t('app.connecting')}</Text>}
      {health.isSuccess && <Text style={styles.text}>{t('app.connected')}</Text>}
      {health.isError && (
        <>
          <Text style={[styles.text, styles.error]}>
            {t(errorKey(health.error instanceof ApiError ? health.error.code : 'generic'))}
          </Text>
          <Pressable style={styles.button} onPress={() => health.refetch()}>
            <Text style={styles.buttonText}>{t('app.retry')}</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.spacing(3), backgroundColor: theme.colors.background },
  text: { fontSize: theme.font.size.lg, color: theme.colors.text },
  error: { color: theme.colors.danger, textAlign: 'center', paddingHorizontal: theme.spacing(6) },
  button: { backgroundColor: theme.colors.primary, borderRadius: theme.radius.md, paddingVertical: theme.spacing(3), paddingHorizontal: theme.spacing(6) },
  buttonText: { color: '#fff', fontSize: theme.font.size.md },
});
