import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { formatMoney } from '../lib/format';
import { theme } from '../theme/theme';
import { Text } from '../ui/text';
import { useCart } from './cart-store';
import { useCartQuote, useSettled } from './use-quote';

/**
 * The bar that stays at the bottom of the shopping screens while the cart has items: how many, the server's total,
 * and the orange "order now" that opens the cart.
 */
export function CartBar() {
  const { t } = useTranslation();
  const lines = useCart((s) => s.lines);
  const settled = useSettled(lines, 400);
  const quote = useCartQuote(settled);
  if (lines.length === 0) return null;
  const total = quote.data?.total;
  const updating = quote.isFetching || settled !== lines;

  return (
    <View style={[{ position: 'absolute', start: theme.spacing(3), end: theme.spacing(3), bottom: theme.spacing(3) }]} pointerEvents="box-none">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('cartBar.open')}
        onPress={() => router.navigate('/cart')}
        style={({ pressed }) => [
          { flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3), backgroundColor: theme.colors.primaryDark, borderRadius: theme.radius.xl, paddingVertical: theme.spacing(2.5), paddingHorizontal: theme.spacing(3), opacity: pressed ? 0.92 : 1 },
          theme.shadow.raised,
        ]}
      >
        <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="cart" size={20} color="#fff" />
          <View style={{ position: 'absolute', top: -4, end: -4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: theme.colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}>
            <Text style={{ color: '#fff', fontSize: theme.font.size.xs, fontWeight: '700', lineHeight: 16 }}>{lines.length}</Text>
          </View>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.colors.onDarkMuted, fontSize: theme.font.size.xs, textAlign: theme.textStart }}>{t('cartBar.items', { count: lines.length })}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing(1.5) }}>
            <Text style={{ color: '#fff', fontSize: theme.font.size.lg, fontWeight: '700', textAlign: theme.textStart }}>{total ? formatMoney(total) : '—'}</Text>
            {updating && <ActivityIndicator size="small" color={theme.colors.onDarkMuted} />}
          </View>
        </View>
        <View style={{ backgroundColor: theme.colors.accent, borderRadius: theme.radius.pill, paddingHorizontal: theme.spacing(4), paddingVertical: theme.spacing(2), flexDirection: 'row', alignItems: 'center', gap: theme.spacing(1) }}>
          <Text style={{ color: '#fff', fontSize: theme.font.size.sm, fontWeight: '700' }}>{t('cartBar.order')}</Text>
          <Ionicons name="chevron-back" size={16} color="#fff" />
        </View>
      </Pressable>
    </View>
  );
}

/** Room to leave under a list so its last row is not hidden behind the bar. */
export const CART_BAR_SPACE = 88;
