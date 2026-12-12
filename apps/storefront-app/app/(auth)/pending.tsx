import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { Text } from '../../src/ui/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { theme } from '../../src/theme/theme';
import { Button, styles } from '../../src/ui/components';

/** After sign-up: nothing else is available until the shop approves the account (plan §5). */
export default function PendingScreen() {
  const { t } = useTranslation();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.background, justifyContent: 'center', padding: theme.spacing(6) }}>
      <View style={[styles.card, { alignItems: 'center', gap: theme.spacing(3), padding: theme.spacing(6) }]}>
        <Ionicons name="time-outline" size={48} color={theme.colors.primary} />
        <Text style={[styles.title, { textAlign: 'center' }]}>{t('auth.pendingTitle')}</Text>
        <Text style={[styles.muted, { textAlign: 'center', fontSize: theme.font.size.md }]}>{t('auth.pendingBody')}</Text>
      </View>
      <View style={{ marginTop: theme.spacing(6) }}>
        <Button title={t('auth.backToLogin')} onPress={() => router.replace('/login')} />
      </View>
    </SafeAreaView>
  );
}
