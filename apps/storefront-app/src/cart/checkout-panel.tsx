import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { formatMoney } from '../lib/format';
import { theme } from '../theme/theme';
import { Text } from '../ui/text';
import { absMoney, type CheckoutView, type RuleTone } from './checkout-view';

const TONE = {
  ok: { color: theme.colors.success, bg: theme.colors.successBg, icon: 'checkmark-circle' },
  warn: { color: theme.colors.warning, bg: theme.colors.warningBg, icon: 'alert-circle' },
  block: { color: theme.colors.danger, bg: theme.colors.dangerBg, icon: 'close-circle' },
} as const;

function Bar({ value, tone }: { value: number; tone: RuleTone }) {
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.border, overflow: 'hidden' }}>
      <View style={{ width: `${Math.round(value * 100)}%`, height: '100%', backgroundColor: TONE[tone].color }} />
    </View>
  );
}

function Message({ tone, text }: { tone: RuleTone; text: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: theme.spacing(2), alignItems: 'flex-start', backgroundColor: TONE[tone].bg, borderRadius: theme.radius.sm, padding: theme.spacing(2) }}>
      <Ionicons name={TONE[tone].icon} size={18} color={TONE[tone].color} />
      <Text style={{ flex: 1, color: TONE[tone].color, fontSize: theme.font.size.sm, textAlign: theme.textStart }}>{text}</Text>
    </View>
  );
}

const row = { flexDirection: 'row', justifyContent: 'space-between' } as const;
const label = { color: theme.colors.textMuted, fontSize: theme.font.size.sm } as const;
const value = { color: theme.colors.text, fontSize: theme.font.size.sm } as const;

/** Minimum order, credit left after this order and overdue invoices, as the server judged them (tier A2). */
export function CheckoutPanel({ view }: { view: CheckoutView }) {
  const { t } = useTranslation();
  const { minimum, credit, overdue } = view;
  if (!minimum && !credit && !overdue) return null;
  return (
    <View style={{ gap: theme.spacing(2) }}>
      {minimum && (
        <View style={{ gap: theme.spacing(1) }}>
          <View style={row}>
            <Text style={label}>{t('checkout.minimumOrder')}</Text>
            <Text style={value}>{formatMoney(minimum.amount)}</Text>
          </View>
          <Bar value={minimum.progress} tone={minimum.remaining ? 'block' : 'ok'} />
          {minimum.remaining && <Message tone="block" text={t('checkout.addToReachMinimum', { amount: formatMoney(minimum.remaining) })} />}
        </View>
      )}
      {credit && (
        <View style={{ gap: theme.spacing(1) }}>
          <View style={row}>
            <Text style={label}>{t('checkout.availableCredit', { limit: formatMoney(credit.limit) })}</Text>
            <Text style={value}>{formatMoney(credit.available)}</Text>
          </View>
          <Bar value={credit.used} tone={credit.tone} />
          {credit.tone === 'ok' ? (
            <View style={row}>
              <Text style={label}>{t('checkout.afterOrder')}</Text>
              <Text style={value}>{formatMoney(credit.afterOrder)}</Text>
            </View>
          ) : (
            <Message
              tone={credit.tone}
              text={t(credit.tone === 'block' ? 'checkout.overLimitBlock' : 'checkout.overLimitWarn', { amount: formatMoney(absMoney(credit.afterOrder)) })}
            />
          )}
        </View>
      )}
      {overdue && (
        <Message
          tone={overdue.tone}
          text={t(overdue.tone === 'block' ? 'checkout.overdueBlock' : 'checkout.overdueWarn', { count: overdue.count, amount: formatMoney(overdue.amount) })}
        />
      )}
    </View>
  );
}
