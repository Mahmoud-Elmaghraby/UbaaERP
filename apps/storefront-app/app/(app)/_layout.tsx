import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../src/auth/session';
import { useCart } from '../../src/cart/cart-store';
import { usePushNotifications } from '../../src/notifications/push';
import { theme } from '../../src/theme/theme';
import { cairo } from '../../src/ui/text';

const icon = (name: ComponentProps<typeof Ionicons>['name']) =>
  function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    return <Ionicons name={name} color={color as string} size={size - 2} />;
  };

export default function AppLayout() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const cartLines = useCart((s) => s.lines.length);
  const insets = useSafeAreaInsets();
  usePushNotifications(status === 'signed_in');
  if (status === 'signed_out') return <Redirect href="/login" />;

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: theme.colors.primaryDark },
        headerTintColor: '#fff',
        headerTitleStyle: cairo('700'),
        headerTitleAlign: 'center',
        tabBarActiveTintColor: theme.colors.primary,
        tabBarInactiveTintColor: theme.colors.textMuted,
        // Arabic labels need more line height than the default bar leaves them.
        tabBarStyle: { height: 66 + insets.bottom, paddingTop: 6, paddingBottom: 8 + insets.bottom },
        tabBarLabelStyle: { fontSize: 12, lineHeight: 18, ...cairo('600'), flexShrink: 0 },
      }}
    >
      <Tabs.Screen name="catalog" options={{ title: t('tabs.catalog'), tabBarIcon: icon('grid-outline') }} />
      <Tabs.Screen
        name="cart"
        options={{ title: t('tabs.cart'), tabBarIcon: icon('cart-outline'), tabBarBadge: cartLines > 0 ? cartLines : undefined }}
      />
      <Tabs.Screen name="orders" options={{ title: t('tabs.orders'), tabBarIcon: icon('receipt-outline') }} />
      <Tabs.Screen name="account" options={{ title: t('tabs.account'), tabBarIcon: icon('person-outline') }} />
    </Tabs>
  );
}
