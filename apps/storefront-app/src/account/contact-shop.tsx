import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { Linking, Pressable, View } from 'react-native';
import { theme } from '../theme/theme';
import { notify } from '../ui/confirm';
import { Skeleton, type IconName } from '../ui/kit';
import { Text } from '../ui/text';
import { styles } from '../ui/components';
import { telUrl, whatsappUrl } from './self-service';
import { useShopInfo } from './use-shop';

async function open(url: string, what: string, failed: (what: string) => string) {
  try {
    await Linking.openURL(url);
  } catch {
    notify(failed(what));
  }
}

function ContactButton({ icon, label, color, onPress }: { icon: IconName; label: string; color: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.spacing(2),
        paddingVertical: theme.spacing(3),
        borderRadius: theme.radius.md,
        borderWidth: 1,
        borderColor: color,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ionicons name={icon} size={20} color={color} />
      <Text style={{ color, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

const WHATSAPP_GREEN = '#1DA851';

/** "Contact the shop": call, WhatsApp and the address, from what staff set in the panel. */
export function ContactShop() {
  const { t } = useTranslation();
  const shop = useShopInfo();
  const failed = (what: string) => t('contact.openFailed', { what });
  if (shop.isPending) return <Skeleton height={48} />;
  if (shop.isError) return null;
  const { phone, whatsapp, address } = shop.data;
  const wa = whatsapp ? whatsappUrl(whatsapp) : null;
  if (!phone && !wa && !address) return <Text style={styles.muted}>{t('contact.none')}</Text>;
  return (
    <View style={{ gap: theme.spacing(2) }}>
      {(phone || wa) && (
        <View style={{ flexDirection: 'row', gap: theme.spacing(2) }}>
          {phone && <ContactButton icon="call-outline" label={t('contact.call')} color={theme.colors.primary} onPress={() => void open(telUrl(phone), t('contact.call'), failed)} />}
          {wa && <ContactButton icon="logo-whatsapp" label={t('contact.whatsapp')} color={WHATSAPP_GREEN} onPress={() => void open(wa, t('contact.whatsapp'), failed)} />}
        </View>
      )}
      {address && (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing(2) }}>
          <Ionicons name="location-outline" size={18} color={theme.colors.textMuted} />
          <Text style={[styles.muted, { flex: 1 }]}>{address}</Text>
        </View>
      )}
    </View>
  );
}
