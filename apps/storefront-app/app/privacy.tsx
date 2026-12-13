import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import { useShopInfo } from '../src/account/use-shop';
import { theme } from '../src/theme/theme';
import { Button, ErrorText } from '../src/ui/components';
import { Card, Skeleton } from '../src/ui/kit';
import { StackHeader } from '../src/ui/stack-header';
import { Text } from '../src/ui/text';

/** The shop's privacy policy (an app-store requirement); open with or without signing in. */
export default function PrivacyScreen() {
  const { t } = useTranslation();
  const shop = useShopInfo();
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <StackHeader title={t('privacy.title')} />
      <ScrollView contentContainerStyle={{ padding: theme.spacing(4) }}>
        <Card>
          {shop.isPending ? (
            <View style={{ gap: theme.spacing(2) }}>
              <Skeleton height={16} width="60%" />
              <Skeleton height={12} />
              <Skeleton height={12} />
              <Skeleton height={12} width="80%" />
            </View>
          ) : shop.isError ? (
            <View style={{ gap: theme.spacing(2) }}>
              <ErrorText error={shop.error} />
              <Button title={t('app.retry')} variant="ghost" onPress={() => void shop.refetch()} />
            </View>
          ) : (
            <Text selectable style={{ color: theme.colors.text, fontSize: theme.font.size.md, lineHeight: 28, textAlign: theme.textStart }}>
              {shop.data.privacyPolicy}
            </Text>
          )}
        </Card>
      </ScrollView>
    </View>
  );
}
