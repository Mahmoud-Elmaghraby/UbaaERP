import { Redirect, Tabs } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Text, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../src/auth/session';
import { useCart } from '../../src/cart/cart-store';
import { theme } from '../../src/theme/theme';

/** Text glyphs for now; an icon set is a later dependency decision. */
const glyph = (g: string) =>
  function TabGlyph({ color }: { color: ColorValue }) {
    return <Text style={{ color, fontSize: 17, lineHeight: 22 }}>{g}</Text>;
  };

export default function AppLayout() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const cartLines = useCart((s) => s.lines.length);
  const insets = useSafeAreaInsets();
  if (status === 'signed_out') return <Redirect href="/login" />;

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: theme.colors.primaryDark },
        headerTintColor: '#fff',
        headerTitleAlign: 'center',
        tabBarActiveTintColor: theme.colors.primary,
        tabBarInactiveTintColor: theme.colors.textMuted,
        // Arabic labels need more line height than the default bar leaves them.
        tabBarStyle: { height: 66 + insets.bottom, paddingTop: 6, paddingBottom: 8 + insets.bottom },
        tabBarLabelStyle: { fontSize: 12, lineHeight: 18, fontWeight: '600', flexShrink: 0 },
      }}
    >
      <Tabs.Screen name="catalog" options={{ title: t('tabs.catalog'), tabBarIcon: glyph('▦') }} />
      <Tabs.Screen
        name="cart"
        options={{ title: t('tabs.cart'), tabBarIcon: glyph('🛒'), tabBarBadge: cartLines > 0 ? cartLines : undefined }}
      />
      <Tabs.Screen name="orders" options={{ title: t('tabs.orders'), tabBarIcon: glyph('☰') }} />
      <Tabs.Screen name="account" options={{ title: t('tabs.account'), tabBarIcon: glyph('◉') }} />
    </Tabs>
  );
}
